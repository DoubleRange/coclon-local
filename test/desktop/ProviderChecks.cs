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
        public Task Serve(int status=200,bool response=false,bool valid=true,bool semantic=false,string sceneName=null,string document=null){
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
                    if(semantic)annotation=json.Serialize(new{action="suggest",subtype="taste",scene="产品设计",topic="界面信息密度",title="界面保持简洁",body="我偏好界面只保留主要操作，把低频选项折叠起来。",indices=new[]{1,2,3},scope="agents",evidence="forged"});
                    if(sceneName!=null)annotation=json.Serialize(new{subtype="preference",title="补充实验的回复顺序",body="不要采用这个改写",scenes=new[]{sceneName},scope="agents"});
                    if(document!=null)annotation=json.Serialize(new{action="update",body=document,scope="project",targetId="bad",evidence="made up"});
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
                    Checks.Press(Checks.Find<Button>(sheet,"model-more"));
                    var auto=Checks.Find<CheckBox>(sheet,"model-automatic");
                    var multi=Checks.Find<CheckBox>(sheet,"model-multi");
                    Checks.Assert(!multi.IsEnabled && multi.IsChecked==false,"multi-turn opt-in off by default");
                    auto.IsChecked=true;multi.IsChecked=true;
                    Checks.Assert(multi.IsEnabled,"multi-turn available with background model");
                    auto.IsChecked=false;
                    Checks.Assert(!multi.IsEnabled && multi.IsChecked==false,"disabling background also clears multi-turn consent");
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
                foreach(bool responses in new[]{false,true}){
                    var custom=new LocalModel(local.Address+(responses?"/responses":""),"mock/model",password);
                    var writing=local.Serve(response:responses,document:"整合后的两句话。");
                    var revision=await custom.Revise("旧正文。","新输入。",System.Threading.CancellationToken.None);
                    await writing;
                    var sent=(Map)testJson.DeserializeObject(local.Sent);
                    var data=(Map)testJson.DeserializeObject(responses?sent.S("input"):sent.Rows("messages")[1].S("content"));
                    Checks.Assert(data.Count==2 && data.S("current")=="旧正文。" && data.S("incoming")=="新输入。" &&
                        revision.S("body")=="整合后的两句话。" && revision.Count==2 && !revision.ContainsKey("scope"),
                        "document transport includes only approved texts and drops provider capabilities");
                }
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
                await RankPoll(false);
                Checks.Assert(background==null && local.Requests==before,"manual mode makes no auto call");
                model=model.Changed(local.Address,"mock/model","",true);
                model.Save();
                await Fire(link,"UserPromptSubmit","我今天才意识到，重要的是珍惜身边的人。");
                await RankPoll(false);
                await Checks.Until(()=>background==null,"private recognition queue");
                Checks.Assert(local.Requests==before,"past inputs and personal material stay local");
                string fresh="以后生活短片要保留合适的转场。";
                await Fire(link,"UserPromptSubmit",fresh);
                replying=local.Serve();
                await RankPoll(false);
                Checks.Assert(local.Requests==before,"no model request before owner action");
                var supplied=(await db.Call("list",new{query=fresh})).Rows("items").Single();
                await OrganizeRequested(supplied);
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
                await OrganizeRequested((await db.Call("list",new{query=badText})).Rows("items").Single());
                await Checks.Until(()=>background==null,"fallback");
                if(!replying.IsCompleted)throw new Exception("unexpected missing fallback request");
                await replying;
                item=(await db.Call("list",new{query=badText})).Rows("items").Single();
                Checks.Assert(modelError!="" && item.S("subtype")=="taste" && item.S("status")=="pending","local fallback keeps candidate after API failure");
                var multiLink=await db.Call("connect",new{name="Codex",automatic=true,canRead=true,canPropose=true,folder=Bundle.Home});
                var autoText="记住以后拍摄素材时优先保留自然光。";
                await Fire(multiLink,"UserPromptSubmit",autoText);
                await Fire(multiLink,"Stop","");
                var routed=(await db.Call("list",new{query="拍摄素材时"})).Rows("items").Single();
                var incoming=new Map{{"id",routed.S("id")},{"count",1},{"autoRoute",true},{"organize",true}};
                var calls=local.Requests;
                await RouteAlert(incoming);
                Checks.Assert(local.Requests==calls && incoming.Yes("organize"),"automatic project model disabled by default");
                await db.Call("checked",new{id=routed.S("id")});
                model.AutoRoute=true;model.Save();ReadModel();
                replying=local.Serve();
                await RouteAlert(incoming);
                if(!replying.IsCompleted)throw new Exception("automatic project provider not contacted");
                await replying;
                var routedRow=await db.Call("detail",new{id=routed.S("id")});
                Checks.Assert(local.Sent.Contains("project") && local.Sent.Contains("拍摄素材时") && !local.Sent.Contains(Bundle.Home)
                    && !incoming.Yes("organize") && routedRow.Yes("modelAssisted") && routedRow.S("scope")=="private" &&
                    routedRow.S("status")=="pending","opted-in automatic project model gets only selected text and cannot approve");
                model.Multi=true;model.Save();ReadModel();await ResetSemantic();
                var lines=new[]{"首页只留一个保存按钮，其余操作收进更多。","导出弹窗只保留主要操作，高级选项折叠起来。","设置页面把低频选项藏起来，只露出最常用的操作。"};
                foreach(var text in lines){
                    await Fire(multiLink,"UserPromptSubmit",text);
                    await Fire(multiLink,"Stop","");
                }
                await Task.Delay(950);
                replying=local.Serve(semantic:true);
                int previousCount=local.Requests;
                var rankJob=await db.Call("semanticJob",new{since=model.Since,local=true});
                var notice=await db.Call("semanticHold",new{id=rankJob.S("id"),indices=new[]{0,1,2}});
                Checks.Assert(notice.Yes("organize") && notice.Yes("multi") && local.Requests==previousCount,"ranked notification before any model call");
                await RouteAlert(notice);
                Checks.Assert(local.Requests==previousCount && notice.Yes("organize"),"automatic project mode cannot send multi-turn evidence");
                var prompt=new Reminder(notice,"偏好",()=>Task.CompletedTask,()=>Task.CompletedTask,()=>Task.CompletedTask,false);
                prompt.Show();await Checks.Shot(prompt,"rank-alert");prompt.Close();
                await OrganizeRequested(notice);
                await Checks.Until(()=>background==null,"multi-turn response");
                if(!replying.IsCompleted)throw new Exception("missing multi-turn request");
                await replying;
                Checks.Assert(lines.All(s=>local.Sent.Contains(s)) && !local.Sent.Contains("助手推测") && !local.Sent.Contains("focused-test") &&
                    !local.Sent.Contains(Bundle.Home) && !local.Sent.Contains("Codex"),"provider receives only the selected user messages");
                var row=(await db.Call("list",new{status="pending",query="低频选项"})).Rows("items").Single();
                var proof=await db.Call("detail",new{id=row.S("id")});
                Checks.Assert(proof.S("scope")=="private" && proof.N("evidenceCount")==3 && !proof.S("evidence").Contains("forged") &&
                    lines.All(s=>proof.S("evidence").Contains(s)),"multi-turn quote provenance and private pending status");
                await Reload();
                Inspect("确认建议",async sheet=>{
                    await Checks.Shot(sheet,"semantic-review");
                    Inspect("查看依据",async child=>{await Checks.Shot(child,"semantic-evidence");child.Close();});
                    Checks.Press(Checks.Named(sheet,"查看 3 条依据"));
                    Checks.Press(Checks.Named(sheet,"稍后"));
                });
                await OpenRecord(row.S("id"));
                model=new LocalModel(local.Address,"test",password){DecisionSince=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()-1,Workspace="test-only"};
                model.Save();ReadModel();await ResetSemantic();
                int decisions=0;
                BailianDecision.Fixture=body=>{
                    decisions++;
                    bool keep=!body.Contains("模拟数据表格");
                    var selection=new Map{{"type","choice"},{"choice",keep?"keep":"skip"},{"confidence",0.9},
                        {"probabilities",new Map{{"keep",keep?0.96:0.02},{"skip",keep?0.02:0.96},{"uncertain",0.02}}}};
                    return new Map{{"model","decision-model"},{"answers",new Map{{"retain",selection}}}};
                };
                const string granular="审稿回复中的补充实验";
                string example="我希望审稿意见涉及补充实验时，先写结论再附表格。";
                await Fire(multiLink,"UserPromptSubmit",example);
                Checks.Assert((await db.Call("list",new{status="pending",query="先写结论再附表格"})).N("count")==0,"new input not pending before provider decision");
                var consult=local.Serve(sceneName:granular);
                await OrganizeNext(model);if(!consult.IsCompleted)throw new Exception("organizer not contacted");await consult;
                await Reload();
                Checks.Assert(local.Sent.Contains(example) && !local.Sent.Contains("action") && !local.Sent.Contains(Bundle.Home) && !state.A("scenes").Contains(granular),"model receives text and cannot create the proposed scene");
                var suggestion=(await db.Call("list",new{status="pending",query="先写结论再附表格"})).Rows("items").Single();
                Inspect("确认建议",async sheet=>{
                    EditorCheck(sheet);
                    var label=Checks.Find<TextBlock>(sheet,"scene-proposal");
                    Checks.Assert(InsideView(label,sheet) && label.Text=="新建 · "+granular,"new scene shown in main confirmation view");
                    await Checks.Shot(sheet,"scene-new");
                    Checks.Press(Checks.Find<Button>(sheet,"commit"));
                });
                await OpenRecord(suggestion.S("id"));
                Checks.Assert(state.A("scenes").Contains(granular),"owner confirmation creates scene");
                await Fire(multiLink,"UserPromptSubmit","我喜欢审稿回复中的补充实验先介绍结论，再写其他内容。");
                consult=local.Serve(sceneName:granular);
                await OrganizeNext(model);if(!consult.IsCompleted)throw new Exception("organizer not contacted");await consult;
                await Reload();
                Checks.Assert(local.Sent.Contains("existing") && !local.Sent.Contains("先写结论再附表格"),"send existing names without previous text");
                var reuse=(await db.Call("list",new{status="pending",query="再写其他内容"})).Rows("items").Single();
                Inspect("确认建议",async sheet=>{
                    var label=Checks.Find<TextBlock>(sheet,"scene-proposal");
                    Checks.Assert(label.Text=="沿用 · "+granular,"existing scene marked as reuse");
                    await Checks.Shot(sheet,"scene-reuse");
                    Checks.Press(Checks.Find<Button>(sheet,"scene-clear"));
                    Checks.Press(Checks.Find<Button>(sheet,"commit"));
                });
                await OpenRecord(reuse.S("id"));
                Checks.Assert((await db.Call("detail",new{id=reuse.S("id")})).A("scenes").Length==0,"owner can skip a scene but keep material");
                await Fire(multiLink,"UserPromptSubmit","请比较两个模拟数据表格。");
                int organized=local.Requests;
                await OrganizeNext(model);
                Checks.Assert(decisions==3 && organized==local.Requests,"skip prevents organizer call");
                BailianDecision.Fixture=null;
                Checks.Assert((await db.Call("list",new{status="pending",query="模拟数据表格"})).N("count")==0,"model skip creates no pending item");
                LocalModel.Clear();ReadModel();modelError="";await ResetSemantic();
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
