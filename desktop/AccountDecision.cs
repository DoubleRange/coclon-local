#if DEV
// Local integration only. The public build and normal user library cannot
// opt into this preview through an environment variable or a URL argument.
using System;
using System.Diagnostics;
using System.Linq;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Map=System.Collections.Generic.Dictionary<string,object>;

namespace Coclon {
    sealed class AccountDecision {
        const string Scope="local:retention:decide", Api="/v1/local-decisions";
        readonly string origin;
        readonly object quotaLock=new object();
        string token="",device="";
        int interval,quotaVersion;
        bool verified;
        long grantEnds,quotaRetry,rateRetry;
        static long Now {get{return DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();}}
        public bool Connected {get{return token!="";}}
        const string Exhausted="暂无可用额度，已暂停发送。";
        const string Limited="免费决策请求过快，已短暂停发。";
        const string Unverified="未能核实免费额度，请刷新后再试。";
        const string Reconnect="授权已失效，请重新连接可可龙账号。";
        public int Remaining {get;private set;}
        public string Summary {
            get {
                if(!Connected)return Reconnect;
                if(!verified)return Unverified;
                if(Now<rateRetry)return Limited;
                if(Remaining>0)return "今日免费决策可用 "+Remaining+" 次 · 多台设备共享";
                if(Now>=quotaRetry)return "额度待更新，下条消息会重新检查。";
                return "暂无可用额度，"+DateTimeOffset.FromUnixTimeMilliseconds(quotaRetry).ToLocalTime().ToString("HH:mm:ss")+" 后可重试。";
            }
        }
        public bool IsStatusMessage(string message){
            return message==Exhausted || message==Limited || message==Unverified || message==Reconnect;
        }
        public static AccountDecision Preview(){
            var input=Environment.GetEnvironmentVariable("COCLON_ACCOUNT_PREVIEW");
            Uri u;
            if(!Bundle.Isolated || !Uri.TryCreate(input,UriKind.Absolute,out u) ||
               u.Scheme!="http" || u.Host!="127.0.0.1" || u.UserInfo!="" ||
               input!=u.GetLeftPart(UriPartial.Authority) || u.Port<1024)return null;
            return new AccountDecision(input);
        }
        AccountDecision(string host){origin=host;}
        async Task<Map> Call(HttpMethod verb,string path,object data,CancellationToken ct,string auth=""){
            ct.ThrowIfCancellationRequested();
            var json=new JavaScriptSerializer{MaxJsonLength=65536,RecursionLimit=16};
            using(var handler=new HttpClientHandler{AllowAutoRedirect=false,UseCookies=false,UseProxy=false,UseDefaultCredentials=false})
            using(var client=new HttpClient(handler){Timeout=TimeSpan.FromSeconds(18),MaxResponseContentBufferSize=65536})
            using(var req=new HttpRequestMessage(verb,origin+path)){
                if(path==Api || path==Api+"/reserve"){
                    if(auth=="" || (verb!=HttpMethod.Delete && token!=auth))throw new InvalidOperationException("请先连接可可龙账号。");
                    req.Headers.Authorization=new AuthenticationHeaderValue("Bearer",auth);
                }
                if(data!=null)req.Content=new StringContent(json.Serialize(data),Encoding.UTF8,"application/json");
                using(var r=await client.SendAsync(req,ct).ConfigureAwait(false)){
                    ct.ThrowIfCancellationRequested();
                    if(auth!="" && verb!=HttpMethod.Delete && token!=auth)throw new OperationCanceledException();
                    if((int)r.StatusCode==401){
                        if(auth!="" && auth==token)Reset();
                        throw new InvalidOperationException(Reconnect);
                    }
                    var result=json.DeserializeObject(await r.Content.ReadAsStringAsync().ConfigureAwait(false)) as Map;
                    ct.ThrowIfCancellationRequested();
                    if(auth!="" && verb!=HttpMethod.Delete && token!=auth)throw new OperationCanceledException();
                    if(!r.IsSuccessStatusCode){
                        if(path=="/connect/token" && (int)r.StatusCode==400){
                            if(result.S("error")=="authorization_pending")return null;
                            if(result.S("error")=="access_denied")throw new InvalidOperationException("已取消账号连接。");
                            throw new InvalidOperationException("连接码已失效，请重新连接。");
                        }
                        if((int)r.StatusCode==429){
                            if(path==Api+"/reserve" && result.S("code")=="quota_exhausted"){
                                ApplyQuota(result,true);
                                throw new InvalidOperationException(Exhausted);
                            }
                            if(auth!="" && token==auth)rateRetry=Now+60000;
                            throw new InvalidOperationException(Limited);
                        }
                        throw new InvalidOperationException("免费决策未完成，未切换到个人接口。");
                    }
                    if(result==null)throw new InvalidOperationException("无法读取决策结果。");
                    return result;
                }
            }
        }
        public async Task<string> Begin(){
            long started=Now;
            var r=await Call(HttpMethod.Post,"/connect/device",new{purpose="local-retention",client_name="可可龙本地版"},CancellationToken.None).ConfigureAwait(false);
            string code=r.S("user_code");
            if(code.Length!=10 || !code.All(Uri.IsHexDigit) || r.S("device_code").Length!=43)throw new InvalidOperationException("无效的连接凭证。");
            if(r.N("expires_in")<10 || r.N("expires_in")>600)throw new InvalidOperationException("连接码时限无效。");
            grantEnds=started+r.N("expires_in")*1000;
            device=r.S("device_code");
            interval=(int)Math.Min(10,Math.Max(5,r.N("interval")));
            // Construct the URL here, never follow a server-supplied origin.
            return origin+"/connect?code="+code;
        }
        public async Task<bool> Claim(CancellationToken ct){
            if(device=="")throw new InvalidOperationException("请先申请设备授权。");
            if(Now>=grantEnds)throw new InvalidOperationException("连接码已过期，请重新连接。");
            var r=await Call(HttpMethod.Post,"/connect/token",new{grant_type="urn:ietf:params:oauth:grant-type:device_code",device_code=device},ct).ConfigureAwait(false);
            if(r==null)return false;
            device="";
            if(r.S("scope")!=Scope || !r.S("access_token").StartsWith("cd1_") || r.S("access_token").Length!=47)
                throw new InvalidOperationException("连接权限不匹配。");
            token=r.S("access_token");
            quotaRetry=rateRetry=0;
            Exception failure=null;
            try {await Status(ct).ConfigureAwait(false);}
            catch(Exception ex){failure=ex;}
            if(failure!=null) {
                // A grant must never survive a failed first balance check.
                try {await Disconnect().ConfigureAwait(false);} catch {}
                System.Runtime.ExceptionServices.ExceptionDispatchInfo.Capture(failure).Throw();
            }
            return true;
        }
        static int Count(Map r,string key){
            object value=r.Value(key);
            return value is int?(int)value:-1;
        }
        int ApplyQuota(Map r,bool exhausted=false,int? expected=null){
            lock(quotaLock){
                if(expected.HasValue && expected.Value!=quotaVersion)return Remaining;
                int left=Count(r,"remaining"),retry=Count(r,"retryAfterMs"),daily=Count(r,"daily");
                quotaVersion++;
                if(r.S("scope")!=Scope || daily<1 || left<0 || left>daily || (exhausted && left!=0) ||
                   (left==0?(retry<=0 || retry>86400000):retry!=0)){
                    verified=false;Remaining=0;
                    throw new InvalidOperationException(Unverified);
                }
                quotaRetry=left==0?Now+retry:0;
                verified=true;
                return Remaining=left;
            }
        }
        public async Task<int> Status(CancellationToken ct){
            // A delayed refresh must not replace a newer decision balance.
            int version=quotaVersion;
            var result=await Call(HttpMethod.Get,Api,null,ct,token).ConfigureAwait(false);
            return ApplyQuota(result,false,version);
        }
        public async Task<string> Connect(Func<bool> open){
            if(token==""){
                var url=await Begin();
                if(!open())throw new OperationCanceledException();
                Process.Start(new ProcessStartInfo{FileName=url,UseShellExecute=true,Verb="open"});
                using(var window=new CancellationTokenSource(TimeSpan.FromMilliseconds(Math.Max(1,grantEnds-Now)))){
                    try{
                        while(true){
                            await Task.Delay(TimeSpan.FromSeconds(interval),window.Token);
                            if(!open())throw new OperationCanceledException();
                            if(await Claim(window.Token))break;
                        }
                        if(!open()){await Disconnect();throw new OperationCanceledException();}
                        if(Remaining<=0){await Disconnect();throw new InvalidOperationException(Exhausted);}
                    }catch(OperationCanceledException){
                        if(window.IsCancellationRequested)throw new InvalidOperationException("连接码已过期，请重新连接。");
                        throw;
                    }
                }
            }else await Status(CancellationToken.None);
            if(Remaining<=0)throw new InvalidOperationException(Exhausted);
            return "account-preview";
        }
        public async Task<Map> Decide(string body,string requestId,CancellationToken ct){
            ct.ThrowIfCancellationRequested();
            if(!Connected)throw new InvalidOperationException(Reconnect);
            if(!verified)throw new InvalidOperationException(Unverified);
            if(Now<quotaRetry)throw new InvalidOperationException(Exhausted);
            if(Now<rateRetry)throw new InvalidOperationException(Limited);
            string auth=token;
            // Never attach the user's input to an allowance check. A cached
            // positive balance is insufficient when another device is active.
            long started=Now;
            var watch=Stopwatch.StartNew();
            var hold=await Call(HttpMethod.Post,Api+"/reserve",new{requestId},ct,auth).ConfigureAwait(false);
            ct.ThrowIfCancellationRequested();
            string proof=hold.S("proof");
            long lifetime=Count(hold,"validForMs");
            if(hold.S("scope")!=Scope || hold.S("requestId")!=requestId || proof.Length!=43 ||
               !proof.All(c=>c=='-' || c=='_' || (c>='0' && c<='9') || (c>='A' && c<='Z') || (c>='a' && c<='z')) ||
               lifetime>15000 || lifetime<=Math.Max(watch.ElapsedMilliseconds,Now-started)+100 || token!=auth)
                throw new InvalidOperationException("未取得有效额度凭证，本次未发送正文。");
            var result=await Call(HttpMethod.Post,Api,new{text=body,requestId,proof},ct,auth).ConfigureAwait(false);
            ApplyQuota(result.M("quota"));
            result.Remove("quota");
            return result;
        }
        void Reset(){
            lock(quotaLock){
                quotaVersion++;
                verified=false;
                device=token="";Remaining=0;quotaRetry=rateRetry=0;
            }
        }
        public async Task Disconnect(){
            string auth=token;
            Reset();
            if(auth!="")await Call(HttpMethod.Delete,Api,new object(),CancellationToken.None,auth).ConfigureAwait(false);
        }
    }
}
#endif
