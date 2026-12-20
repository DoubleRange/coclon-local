using System;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Collections.Generic;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Map=System.Collections.Generic.Dictionary<string,object>;

namespace Coclon {
    // One-shot loopback server, never shipped. No actual account, model,
    // public listener or external connection is used by the test process.
    sealed class ProviderCheck:IDisposable {
        readonly TcpListener server=new TcpListener(IPAddress.Loopback,0);
        public string Address {get{return "http://127.0.0.1:"+((IPEndPoint)server.LocalEndpoint).Port+"/v1";}}
        public string Sent,Headers;
        public int Requests;
        readonly JavaScriptSerializer json=new JavaScriptSerializer();
        public ProviderCheck(){server.Start(1);}
        public void Dispose(){server.Stop();}
        public Task Serve(int status=200,bool response=false,bool valid=true){
            return Task.Run(async ()=>{
                using(var socket=await server.AcceptTcpClientAsync())using(var stream=socket.GetStream()){
                    Requests++;
                    var listener=new StringBuilder();
                    int b;
                    socket.ReceiveTimeout=5500;
                    while((b=stream.ReadByte())>=0 && listener.Length<16000) {
                        listener.Append((char)b);
                        if(listener.ToString().EndsWith("\r\n\r\n"))break;
                    }
                    Headers=listener.ToString();
                    if(Headers.ToLowerInvariant().Contains("expect: 100-continue")) {
                        var next=Encoding.ASCII.GetBytes("HTTP/1.1 100 Continue\r\n\r\n");
                        await stream.WriteAsync(next,0,next.Length);
                    }
                    int size=Int32.Parse(Headers.Split('\n').First(l=>l.StartsWith("Content-Length:",StringComparison.OrdinalIgnoreCase)).Split(':')[1].Trim());
                    var data=new byte[size];int pos=0;
                    while(pos<size){int n=await stream.ReadAsync(data,pos,size-pos);if(n==0)throw new Exception("early EOF");pos+=n;}
                    Sent=Encoding.UTF8.GetString(data);
                    string annotation=json.Serialize(new{title="模型识别的标题",subtype="taste",scenes=new[]{"视频创作"},scope="project",command="not-executed",body="此改写不能生效"});
                    string payload=response?json.Serialize(new{output=new[]{new{type="message",content=new[]{new{type="output_text",text=annotation}}}}}):
                        json.Serialize(new{choices=new[]{new{message=new{content=annotation}}}});
                    if(!valid)payload="<html>invalid</html>";
                    var bytes=Encoding.UTF8.GetBytes(payload);
                    var header=Encoding.ASCII.GetBytes("HTTP/1.1 "+status+" test\r\n"+
                        (status==302?"Location: "+Address+"/redirect\r\n":"")+
                        "Content-Type: application/json\r\nContent-Length: "+bytes.Length+"\r\nConnection: close\r\n\r\n");
                    await stream.WriteAsync(header,0,header.Length);
                    await stream.WriteAsync(bytes,0,bytes.Length);
                }
            });
        }
    }
    sealed partial class Shell {
        async Task ProviderTests(){
            Checks.Assert(model==null && !LocalModel.Exists,"offline default");
            foreach(string url in new[]{"http://api.invalid/v1","https://fake@api.invalid/v1","https://api.invalid/v1?key=bad","file:///tmp/app","http://localhost.invalid/v1"}){
                bool rejected=false;
                try{LocalModel.Resolve(url);}catch(InvalidOperationException){rejected=true;}
                if(!rejected)throw new Exception("provider URL allowed");
            }
            Checks.Assert(true,"insecure endpoints and embedded credentials rejected");
            using(var local=new ProviderCheck()) {
                string password="qa-secret-never-persist-in-clear";
                var replying=local.Serve();
                Inspect("自定义模型 API",async sheet=>{
                    Checks.Find<TextBox>(sheet,"model-url").Text=local.Address;
                    Checks.Find<TextBox>(sheet,"model-name").Text="mock/model";
                    Checks.Find<PasswordBox>(sheet,"model-key").Password=password;
                    Checks.Press(Checks.Find<Button>(sheet,"test-model"));
                    await Checks.Until(()=>!sheet.Busy,"timeout in API test");
                    Checks.Assert(sheet.Error.Visibility!=Visibility.Visible,"visible test button accepts compatible provider");
                    Checks.Press(Checks.Find<Button>(sheet,"save-model"));
                });
                await ModelSettings();await replying;
                Checks.Assert(local.Headers.Contains("POST /v1/chat/completions ") && local.Headers.Contains("Authorization: Bearer "+password) &&
                    !local.Sent.Contains(password) && !local.Sent.Contains("只用于核对") && !local.Sent.Contains(Bundle.Home),"HTTP chat, scoped body, isolated bearer");
                Checks.Assert(LocalModel.Exists && LocalModel.Read().HasSecret && !Encoding.UTF8.GetString(File.ReadAllBytes(Path.Combine(Bundle.Home,"model.dat"))).Contains(password),
                    "DPAPI encrypted settings readable for this user");
                bool denied=false;
                try{model.Changed("https://example.invalid/v1","another","",false);}catch(InvalidOperationException){denied=true;}
                Checks.Assert(denied,"secret cannot follow changed endpoint");
                var answer=await RequestTest(local,true,200,true);
                Checks.Assert(local.Headers.Contains("POST /v1/responses ") && answer.S("subtype")=="taste" && answer.Count==3 && !answer.ContainsKey("scope") && !answer.ContainsKey("body"),"responses + discard writes and extra instructions");
                foreach(int bad in new[]{302,401,429,500,200}){
                    string reason="";
                    try{await RequestTest(local,false,bad,false);}catch(InvalidOperationException ex){reason=ex.Message;}
                    Checks.Assert(reason!="" && !reason.Contains(password) && (bad!=302||reason.Contains("重定向")),"HTTP failure isolated "+bad);
                }
                var link=await db.Call("connect",new{projectId=DefaultProject,name="测试输入",canRead=false,canPropose=true,folder=Bundle.Home});
                string earlier="今后纪录片转场先减少配乐。";
                await Fire(link,"UserPromptSubmit",earlier);
                int before=local.Requests;
                TryOrganize();
                Checks.Assert(background==null && local.Requests==before,"manual mode makes no auto call");
                model=model.Changed(local.Address,"mock/model","",true);
                model.Save();
                await Fire(link,"UserPromptSubmit","我今天才意识到，重要的是珍惜身边的人。");
                TryOrganize();
                await Checks.Until(()=>background==null,"private recognition queue");
                Checks.Assert(local.Requests==before,"past inputs and personal material stay local");
                string fresh="以后生活短片要保留合适的转场。";
                await Fire(link,"UserPromptSubmit",fresh);
                replying=local.Serve();
                TryOrganize();
                await Checks.Until(()=>background==null,"model queue did not finish");
                if(!replying.IsCompleted)throw new Exception("provider did not receive a request");
                await replying;
                var messages=((Map)testJson.DeserializeObject(local.Sent)).Rows("messages");
                Checks.Assert(messages.Length==2 && messages[1].S("content")==fresh && !local.Sent.Contains(earlier),"opt-in sends only authorized fragment");
                var item=(await db.Call("list",new{query=fresh})).Rows("items").Single();
                var candidate=await db.Call("detail",new{id=item.S("id")});
                Checks.Assert(candidate.S("title")=="模型识别的标题" && candidate.S("status")=="pending" &&
                    candidate.S("scope")=="private" && candidate.S("body")==fresh,"model cannot rewrite, approve or share");
                var badText="我更喜欢把静音片段留在短片片尾。";
                await Fire(link,"UserPromptSubmit",badText);
                replying=local.Serve(500);
                TryOrganize();
                await Checks.Until(()=>background==null,"fallback");
                if(!replying.IsCompleted)throw new Exception("unexpected missing fallback request");
                await replying;
                item=(await db.Call("list",new{query=badText})).Rows("items").Single();
                Checks.Assert(modelError!="" && item.S("subtype")=="taste" && item.S("status")=="pending","local fallback keeps candidate after API failure");
                LocalModel.Clear();ReadModel();modelError="";
                Checks.Assert(!LocalModel.Exists && model==null,"provider settings removed");
            }
        }
        static async Task<Map> RequestTest(ProviderCheck provider,bool response,int status,bool valid){
            var serve=provider.Serve(status,response,valid);
            var client=new LocalModel(provider.Address+(response?"/responses":""),"fake","test");
            var result=await client.Recognize("我喜欢柔和的转场。");
            await serve;
            return result;
        }
    }
}
