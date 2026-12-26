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
        string token="",device="";
        int interval;
        long grantEnds,quotaRetry,rateRetry;
        static long Now {get{return DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();}}
        public bool Connected {get{return token!="";}}
        const string Exhausted="当前免费额度已用完，已暂停发送。";
        const string Limited="免费决策请求过快，已短暂停发。";
        public int Remaining {get;private set;}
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
                                ApplyQuota(result);
                                throw new InvalidOperationException(Exhausted);
                            }
                            if(auth!="" && token==auth)rateRetry=Now+60000;
                            throw new InvalidOperationException(Limited);
                        }
                        if((int)r.StatusCode==401){if(auth==token){token="";Remaining=0;}throw new InvalidOperationException("授权已失效，请重新连接可可龙账号。");}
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
            await Status(ct).ConfigureAwait(false);
            return true;
        }
        int ApplyQuota(Map r){
            long left=r.N("remaining"),retry=r.N("retryAfterMs");
            if(r.S("scope")!=Scope || !r.ContainsKey("remaining") || left<0 || left>r.N("daily")
               || (left==0 && (retry<=0 || retry>86400000)))throw new InvalidOperationException("无法核实免费额度。");
            quotaRetry=left==0?Now+retry:0;
            return Remaining=checked((int)left);
        }
        public async Task<int> Status(CancellationToken ct){
            return ApplyQuota(await Call(HttpMethod.Get,Api,null,ct,token).ConfigureAwait(false));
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
            long lifetime=hold.N("validForMs");
            if(hold.S("scope")!=Scope || hold.S("requestId")!=requestId || proof.Length!=43 ||
               lifetime>15000 || lifetime<=Math.Max(watch.ElapsedMilliseconds,Now-started)+100 || token!=auth)
                throw new InvalidOperationException("未取得有效额度凭证，本次未发送正文。");
            var result=await Call(HttpMethod.Post,Api,new{text=body,requestId,proof},ct,auth).ConfigureAwait(false);
            ApplyQuota(result.M("quota"));
            result.Remove("quota");
            return result;
        }
        public async Task Disconnect(){
            string auth=token;
            device=token="";Remaining=0;quotaRetry=rateRetry=0;
            if(auth!="")await Call(HttpMethod.Delete,Api,new object(),CancellationToken.None,auth).ConfigureAwait(false);
        }
    }
}
#endif
