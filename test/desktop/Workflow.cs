using System;
using System.IO;
using System.IO.Compression;
using System.Text;
using System.Diagnostics;
using System.Threading.Tasks;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Threading;
using Map=System.Collections.Generic.Dictionary<string,object>;

namespace Coclon {
    sealed partial class Shell {
        [DllImport("user32.dll")]static extern IntPtr GetForegroundWindow();
        static readonly JavaScriptSerializer testJson=new JavaScriptSerializer();
        static string Frame(object input){return testJson.Serialize(input)+"\n";}
        static async Task<string> SendToClient(Map config,string data,string key) {
            return await Task.Run(()=>{
                var entry=(Map)testJson.DeserializeObject(config.S("entry"));
                var info=new ProcessStartInfo{FileName=entry.S("command"),CreateNoWindow=true,UseShellExecute=false,
                    RedirectStandardInput=true,RedirectStandardOutput=true,RedirectStandardError=true,StandardOutputEncoding=new UTF8Encoding(false)};
                info.EnvironmentVariables.Remove("NODE_OPTIONS");
                if(key=="") {
                    info.Arguments=String.Join(" ",entry.A("args").Select(o=>"\""+o+"\""));
                    info.EnvironmentVariables["COCLON_CONNECTION"]=entry.M("env").S("COCLON_CONNECTION");
                }else{
                    info.Arguments="--disable-warning=ExperimentalWarning \""+Path.Combine(Bundle.Runtime,"bin","adapter.mjs")+"\" hook \""+Bundle.Home+"\" "+key;
                }
                using(var process=Process.Start(info)){
                    var stdout=process.StandardOutput.ReadToEndAsync();
                    var stderr=process.StandardError.ReadToEndAsync();
                    var chunk=Encoding.UTF8.GetBytes(data);
                    process.StandardInput.BaseStream.Write(chunk,0,chunk.Length);
                    process.StandardInput.Close();
                    if(!process.WaitForExit(8000)){process.Kill();throw new Exception("child timeout");}
                    if(process.ExitCode!=0 || stderr.Result!="")throw new Exception("adapter error");
                    return stdout.Result.Trim();
                }
            });
        }
        static async Task<Map> Tool(Map config,string tool,object args){
            string request=Frame(new{jsonrpc="2.0",id=1,method="initialize",@params=new{protocolVersion="2025-06-18"}})+
                Frame(new{jsonrpc="2.0",method="notifications/initialized"})+
                Frame(new{jsonrpc="2.0",id=2,method="tools/call",@params=new{name="coclon_"+tool,arguments=args}});
            var reply=await SendToClient(config,request,"");
            var response=(Map)testJson.DeserializeObject(reply.Split('\n').Last());
            var result=response.M("result");
            if(result==null || result.Yes("isError"))throw new Exception("tool "+tool+" failed");
            return (Map)testJson.DeserializeObject(result.Rows("content")[0].S("text"));
        }
        static async Task Fire(Map config,string kind,string prompt) {
            var setup=(Map)testJson.DeserializeObject(config.S("hooks"));
            var key=setup.M("hooks").Rows(kind)[0].Rows("hooks")[0].S("command").Split(' ').Last();
            string request=Frame(new{hook_event_name=kind,cwd=Bundle.Home,prompt,session_id="focused-test",last_assistant_message="不要读取助手推测"});
            if(await SendToClient(config,request,key)!="{}")throw new Exception("hook reply");
        }
        static bool InsideView(FrameworkElement node,Window window) {
            if(!node.IsVisible || node.ActualWidth<1 || node.ActualHeight<1)return false;
            var root=(FrameworkElement)window.Content;
            var pos=node.TranslatePoint(new Point(0,0),root);
            return pos.X>=-1 && pos.Y>=-1 && pos.X+node.ActualWidth<=root.ActualWidth+1 && pos.Y+node.ActualHeight<=root.ActualHeight+1;
        }
        static void EditorCheck(Sheet sheet){
            var save=Checks.Find<Button>(sheet,"commit");
            var body=Checks.Find<TextBox>(sheet,"edit-body");
            var share=Checks.Find<ComboBox>(sheet,"edit-access");
            Checks.Assert(InsideView(save,sheet)&&InsideView(body,sheet)&&InsideView(share,sheet),"D2 same viewport for text, scope and decision");
            Checks.Assert(save.Focusable && share.Focusable && body.Focusable && AutomationProperties.GetName(save)!="" &&
                AutomationProperties.GetName(body)!="" && AutomationProperties.GetName(share)!="","E3 name and keyboard navigation");
        }
        async Task CheckAutomaticReview(){
            await ShowPage("pending");
            var agent=await db.Call("connect",new{name="Cursor",automatic=true,canRead=true,canPropose=true,folder=Bundle.Home});
            await Fire(agent,"UserPromptSubmit","以后剪辑短片计划时，我偏好保留海浪原声。");
            await Reload();
            var item=(await db.Call("list",new{status="pending",query="海浪原声"})).Rows("items").Single();
            Inspect("确认建议",async sheet=>{
                EditorCheck(sheet);
                var folder=Checks.Find<ComboBox>(sheet,"edit-project");
                var access=Checks.Find<ComboBox>(sheet,"edit-access");
                Checks.Assert(ProjectName(KeyOf(folder))=="短片计划" && KeyOf(access)=="private","project inference leaves visibility private");
                await Checks.Shot(sheet,"review-auto");
                folder.SelectedItem=folder.Items.Cast<Choice>().Single(c=>c.Key==DefaultProject);
                access.SelectedItem=access.Items.Cast<Choice>().Single(c=>c.Key=="agents");
                Checks.Press(Checks.Find<Button>(sheet,"commit"));
            });
            await OpenRecord(item.S("id"));
            var saved=await db.Call("detail",new{id=item.S("id")});
            Checks.Assert(saved.S("projectId")==DefaultProject && saved.S("scope")=="agents","change project and approve independently");
        }
        async Task Workflow(){
            var pid=DefaultProject;
            var agent=await db.Call("connect",new{name="Codex",canRead=true,canPropose=true,projectId=pid,folder=Bundle.Home,scenes=new[]{"视频创作"}});
            await db.Call("settings",new{pausedUntil=0,showText=false,alerts=true});
            await ShowPage("pending");
            Checks.Assert(tray.Visible && !exiting,"tray alive");
            hiddenNotified=true;Close();
            Checks.Assert(!IsVisible && tray.Visible,"window close keeps tray");
            var before=GetForegroundWindow();
            string text="以后剪辑生活短片时，我更喜欢保留自然的现场声，少用电子音效。";
            await Fire(agent,"UserPromptSubmit",text);
            await Fire(agent,"UserPromptSubmit",text);
            var pending=await db.Call("list",new{status="pending"});
            Checks.Assert(pending.N("count")==1 && pending.Rows("items")[0].S("subtype")=="taste","A1 A8 input capture and deduplication");
            string id=pending.Rows("items")[0].S("id");
            var timer=Stopwatch.StartNew();
            await Fire(agent,"Stop","");
            Checks.Log("desktopAvailable="+DesktopAvailable());
            poll.Start();
            await Checks.Until(()=>popup!=null && popup.IsVisible,"notification not visible in six seconds",6000);
            poll.Stop();
            Checks.Assert(timer.ElapsedMilliseconds<6000,"A2 Stop to visible ms="+timer.ElapsedMilliseconds);
            Checks.Assert(!popup.ShowActivated && !popup.IsActive && GetForegroundWindow()==before,"A3 foreground unchanged");
            Checks.Assert(!Checks.Tree<TextBlock>(popup).Any(t=>t.Text.Contains("现场声")),"A4 private text hidden");
            await Checks.Shot(popup,"24-private");
            await Checks.Until(()=>!ticking,"desktop confirmation of the rendered notification");
            Checks.Press(Checks.Named(popup,"稍后"));
            Checks.Assert(popup==null && (await db.Call("list",new{status="pending"})).N("count")==1,"A6 later preserves pending");
            var fullBody="我慢慢意识到，给自己留一点空白很重要。\n\n"+
                String.Concat(Enumerable.Repeat("日程排得太满，就很难静下来想清楚今天最重要的事。",15))+
                "\n最后，给每次选择留出余地。";
            Notify(new Map{{"count",1},{"kind","judgment"},{"subtype","insight"},{"preview",fullBody},{"fullPreview",true}},false);
            await Checks.Shot(popup,"full-preview-long");
            var previewReader=Checks.Find<ScrollViewer>(popup,"reminder-content");
            var paragraph=(TextBlock)previewReader.Content;
            Checks.Assert(paragraph.Text==fullBody && previewReader.ScrollableHeight>0 && previewReader.ScrollableWidth==0 &&
                InsideView(Checks.Find<Button>(popup,"review-alert"),popup) && popup.ActualHeight<SystemParameters.WorkArea.Height,
                "Full reminder wraps and scrolls without truncation and keeps review visible");
            previewReader.ScrollToEnd();previewReader.UpdateLayout();
            Checks.Assert(previewReader.VerticalOffset>0 && !popup.IsActive,"Full reminder reaches the last line without taking focus");
            await Checks.Shot(popup,"full-preview-end");
            popup.Close();
            await db.Call("settings",new{showText=true});
            var suggestion=await Tool(agent,"propose",new{kind="judgment",subtype="taste",title="生活短片的声音",body="生活短片转场时，保留自然的现场声，少用电子音效。",scenes=new[]{"视频创作"},evidence="只用于核对的片段。"});
            var quick=new Map{{"count",1},{"kind","judgment"},{"subtype","taste"},{"scenes",new object[]{"视频创作"}},{"preview","生活短片转场时，保留自然的现场声，少用电子音效。"},
                {"id",suggestion.S("id")},{"revision",suggestion.N("revision")},{"canSave",true}};
            Notify(quick,false);
            await Checks.Shot(popup,"01-alert");
            Checks.Press(Checks.Named(popup,"仅自己保存"));
            await Checks.Until(()=>popup!=null && popup.IsVisible && popup.Title=="可可龙","quick save receipt");
            await Checks.Shot(popup,"28-receipt");
            var saved=await db.Call("detail",new{id=suggestion.S("id")});
            Checks.Assert(saved.S("scope")=="private"&&saved.S("status")=="active","A5 quick private save by one click");
            Checks.Assert(!IsVisible && !popup.IsActive && !popup.ShowActivated,"tray-only save receipt");
            Checks.Press(Checks.Named(popup,"撤销"));
            await Checks.Until(()=>popup==null && feedback.Visibility==Visibility.Visible,"receipt undo");
            var reset=await db.Call("detail",new{id=saved.S("id")});
            Checks.Assert(reset.S("status")=="pending"&&!IsVisible,"undo from tray without main window");
            feedback.Visibility=Visibility.Collapsed;
            var reader=await db.Call("connect",new{projectId=pid,name="Claude Code",canRead=true,canPropose=true});
            var method=await Tool(reader,"propose",new{kind="skill",subtype="method",title="核对文献的三步法",
                body="先看原文，再核对页码，最后检查引用格式。",scenes=new[]{"学术研究"}});
            await Tool(agent,"propose",new{kind="judgment",subtype="insight",title="给自己一点时间",body="我渐渐意识到，留一点空白也很重要。"});
            await ShowPage("pending");Show();
            await Checks.Shot(this,"03-inbox");
            Notify(new Map{{"count",3}},false);
            await Checks.Shot(popup,"32-grouped");
            Checks.Assert(Checks.Tree<TextBlock>(popup).Any(t=>t.Text.Contains("3 条建议")),"A9 grouped presentation");
            Checks.Press(Checks.Named(popup,"稍后"));
            Checks.Assert(Checks.Tree<Button>(this).Where(b=>AutomationProperties.GetName(b)=="查看建议").Take(3).All(b=>InsideView(b,this)),"E1 first three review buttons in view");
            var manual=await db.Call("detail",new{id});
            await Decision(manual,"reject");
            await ShowPage("archived");feedback.Visibility=Visibility.Collapsed;
            await Checks.Shot(this,"18-archive");
            var archived=(await db.Call("list",new{status="archived"})).Rows("items")[0];
            await Decision(archived,"restore");feedback.Visibility=Visibility.Collapsed;
            Checks.Assert((await db.Call("detail",new{id})).S("status")=="pending","A7 ignored suggestion restores to pending");
            await ShowPage("pending");
            quick["revision"]=reset.N("revision");
            quick["preview"]="";
            Inspect("确认建议",async dock=>{
                Checks.Press(Checks.Find<Button>(dock,"edit-details"));
                await Checks.Shot(dock,"30-details");
                Inspect("查看依据",async source=>{await Checks.Shot(source,"27-evidence");source.Close();});
                Checks.Press(Checks.Named(dock,"查看依据"));
                dock.Close();await Task.FromResult(0);
            });
            await OpenRecord(saved.S("id"));
            Hide();
            Notify(quick,false);
            bool completed=false;
            Inspect("确认建议",async sheet=>{
                Checks.Assert(!IsVisible,"single review while shell stays hidden");
                EditorCheck(sheet);
                await Checks.Shot(sheet,"08-review-simple");
                Checks.Press(Checks.Find<Button>(sheet,"commit"));
                completed=true;
            });
            Checks.Press(Checks.Named(popup,"查看建议"));
            await Checks.Until(()=>completed && OwnedWindows.Count==0 && popup!=null && popup.IsVisible && popup.Title=="可可龙","approval did not complete");
            var v=await db.Call("detail",new{id=saved.S("id")});
            Checks.Assert(!IsVisible && v.S("status")=="active" && v.S("scope")=="private","D2 real reminder to approved in two clicks");
            Checks.Press(Checks.Named(popup,"关闭"));
            tray.ContextMenuStrip.Items[0].PerformClick();
            Checks.Assert(IsVisible && tray.Visible,"D10 tray reopens shell");
            feedback.Visibility=Visibility.Collapsed;
            Inspect("编辑记录",async sheet=>{
                var access=Checks.Find<ComboBox>(sheet,"edit-access");
                access.SelectedIndex=1;
                await Checks.Shot(sheet,"20-edit");
                Checks.Press(Checks.Find<Button>(sheet,"commit"));
            });
            await OpenRecord(saved.S("id"));
            v=await db.Call("detail",new{id=saved.S("id")});
            Checks.Assert(v.S("scope")=="project" && (await Tool(reader,"recall",new{query="现场声"})).Rows("items").Length==1,"C3 confirmed scope reaches another process");
            Inspect("版本记录",async sheet=>{
                await Checks.Shot(sheet,"22-history");
                Inspect("历史版本",async detail=>{await Checks.Shot(detail,"23-read");detail.Close();sheet.Close();});
                Checks.Press(Checks.Named(sheet,"查看"));
            });
            await History(this,v);
            var change=await Tool(reader,"propose",new{kind="judgment",targetId=v.S("id"),targetRevision=v.N("revision"),body="生活短片转场时，保留自然的现场声，避免过多音效。"});
            Inspect("确认修改",async sheet=>{
                await Checks.Shot(sheet,"21-revision");
                Checks.Press(Checks.Find<Button>(sheet,"commit"));
            });
            await OpenRecord(change.S("id"));
            var updated=await db.Call("detail",new{id=v.S("id")});
            Checks.Assert(updated.S("body").Contains("避免过多"),"reviewed diff and committed change");
            await Decision(updated,"undo");
            Checks.Assert((await db.Call("detail",new{id=v.S("id")})).S("body")==v.S("body"),"C8 review undo");
            await db.Call("decide",new{id=method.S("id"),revision=method.N("revision"),action="approve",scope="project"});
            await Materials();
            feedback.Visibility=Visibility.Collapsed;
            await db.Call("save",new{projectId=pid,kind="memory",subtype="note",scenes=new[]{"产品设计"},title="访谈前的准备",body="先介绍目的，询问是否方便录音。",scope="private"});
            await db.Call("save",new{projectId=pid,kind="memory",subtype="reference",scenes=new[]{"学术研究"},title="研究设计参考书目",body="整理与实验设计相关的论文和教材。",scope="project"});
            await ShowPage("memory");
            await Checks.Shot(this,"06-memory");
            await ShowPage("skill");
            await Checks.Shot(this,"07-skills");
            await ShowPage("judgment");
            await Checks.Shot(this,"05-narrative");
            Checks.Press(Checks.Find<Button>(this,"filter"));
            var identityOnly=Checks.Find<ComboBox>(this,"projectFilter");
            identityOnly.SelectedIndex=1;
            await Checks.Until(()=>!Checks.Tree<TextBlock>(view).Any(t=>t.Text=="生活短片的声音") && Checks.Tree<TextBlock>(view).Any(t=>t.Text.Contains("给自己留一点空白")),"personal filter");
            await Checks.Shot(this,"29-personal");
            Checks.Assert(!Checks.Find<ComboBox>(this,"sceneFilter").IsEnabled && project==IdentityFilter,"personal records kept apart from scene projects");
            Width=900;Height=550;
            await ShowPage("memory");
            Checks.Press(Checks.Find<Button>(this,"filter"));
            await Checks.Shot(this,"small");
            Checks.Assert(InsideView(Checks.Find<ComboBox>(this,"typeFilter"),this)&&InsideView(Checks.Find<Button>(this,"compose"),this),"E2 compact window filters and action");
            search.Text="访谈";
            await Task.Delay(315);
            await Checks.Shot(this,"small-filtered");
            Checks.Assert(Checks.Tree<TextBlock>(view).Any(t=>t.Text=="访谈前的准备") && !Checks.Tree<TextBlock>(view).Any(t=>t.Text=="研究设计参考书目"),"D4 filter by search");
            await ShowPage("settings");
            await Checks.Shot(this,"small-settings");
            pauseItem.PerformClick();
            await Checks.Until(()=>Settings.Yes("capturePaused") && pauseItem.Text=="恢复采集和发送","tray pause");
            Checks.Assert(!muteItem.Enabled && (await db.Call("recent")).Yes("capturePaused"),"pause covers reader and survives state refresh");
            await Checks.Shot(this,"capture-paused");
            pauseItem.PerformClick();
            await Checks.Until(()=>!Settings.Yes("capturePaused") && pauseItem.Text=="暂停采集和发送","tray resume");
            muteItem.PerformClick();
            await Checks.Until(()=>Settings.N("pausedUntil")>0 && muteItem.Text=="恢复提醒","tray mute");
            Checks.Assert(Settings.N("pausedUntil")>DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),"tray quiet setting enabled");
            muteItem.PerformClick();
            await Checks.Until(()=>Settings.N("pausedUntil")==0 && muteItem.Text=="仅静音一小时","tray unmute");
            feedback.Visibility=Visibility.Collapsed;
            Checks.Assert(Settings.N("pausedUntil")==0,"tray quiet setting resumed");
            Width=1060;Height=754;
        }
        async Task DiscoveredSkillChecks(){
            if(!Bundle.Isolated)throw new InvalidOperationException();
            var body="---\r\nname: review-flow\r\ndescription: 检查界面主要流程和异常处理。\r\n---\r\n# 评审流程\r\n\r\n1. 检查主要任务能否完成。\r\n2. 检查出错时输入是否保留。\r\n3. 验证撤销。\r\n";
            foreach(string client in new[]{"test-client","test-claude"}){
                var dir=Directory.CreateDirectory(Path.Combine(Bundle.Home,client,"skills",client=="test-client"?"review-flow":"paper-check"));
                File.WriteAllText(Path.Combine(dir.FullName,"SKILL.md"),client=="test-client"?body:"检查论文中的引用。",new UTF8Encoding(false));
                File.WriteAllText(Path.Combine(dir.FullName,"ignore.txt"),"not selected");
            }
            var initial=(await db.Call("list",new{kind="skill",status="active"})).N("count");
            var found=(await db.Call("discoverSkills")).Rows("skills");
            Checks.Assert(found.Length==2,"isolated local skill detection");
            var row=found.Single(x=>x.S("name")=="review-flow");
            feedback.Visibility=Visibility.Collapsed;
            Notify(new Map{{"count",2},{"localSkills",true}},false);
            await Checks.Shot(popup,"skills-notice");
            Checks.Assert(!Checks.Tree<TextBlock>(popup).Any(x=>x.Text.Contains("review-flow")),"skill notice omits folder names");
            Checks.Press(Checks.Find<Button>(popup,"view-skills"));
            string id="inspect-"+row.S("id");
            await Checks.Until(()=>Checks.Tree<Button>(this).Any(b=>AutomationProperties.GetAutomationId(b)==id),"view discovered skills");
            await Checks.Shot(this,"skills-local");
            bool cancelled=false;
            Inspect("导入技能",async sheet=>{
                Checks.Assert(Checks.Find<TextBox>(sheet,"skill-source").IsReadOnly,"read-only skill preview");
                await Checks.Shot(sheet,"skills-review");
                Checks.Press(Checks.Named(sheet,"取消"));cancelled=true;
            });
            Checks.Press(Checks.Find<Button>(this,id));
            await Checks.Until(()=>cancelled && OwnedWindows.Count==0,"cancel skill preview");
            Checks.Assert((await db.Call("list",new{kind="skill",status="active"})).N("count")==initial,"cancel does not import");
            Inspect("导入技能",async sheet=>{
                Checks.Press(Checks.Find<Button>(sheet,"confirm-import"));
                await Task.FromResult(0);
            });
            await ReviewSkill(row);
            var match=(await db.Call("list",new{kind="skill",query="review-flow",status="active"})).Rows("items").Single();
            var saved=await db.Call("detail",new{id=match.S("id")});
            Checks.Assert(saved.S("scope")=="private" && saved.S("body")==body && saved.Rows("files").Length==0,"confirmed skill private with original bytes and no implicit attachments");
            Checks.Assert((await db.Call("discoverSkills")).Rows("skills").Length==1,"only selected skill imported");
        }
        async Task Materials(){
            var parent=Path.Combine(Bundle.Home,"发布前检查");
            var refs=Directory.CreateDirectory(Path.Combine(parent,"references")).FullName;
            string path=Path.Combine(parent,"SKILL.md");
            string file=Path.Combine(refs,"校对-"+new string('示',44)+".md");
            if(file.Length>245)file=Path.Combine(refs,"校对.md");
            string text="---\r\nname: 发布前检查\r\n---\r\n检查边界用例、变更记录和回退步骤。\r\n";
            string attachment="核对记录。\n再检查。\r\n";
            File.WriteAllText(path,text,new UTF8Encoding(false));
            File.WriteAllText(file,attachment,new UTF8Encoding(false));
            var material=ReadMaterial(path,new[]{file});
            await IdentifyMaterial(material);
            Inspect("导入资料",async sheet=>{
                await Checks.Shot(sheet,"25-import");
                EditorCheck(sheet);
                Checks.Press(Checks.Named(sheet,"参考文件（1）"));
                await Dispatcher.Yield(DispatcherPriority.Loaded);
                Inspect("参考文件",async child=>{await Checks.Shot(child,"26-reference");child.Close();});
                Checks.Press(Checks.Named(sheet,material.Rows("files")[0].S("path")));
                Checks.Press(Checks.Find<Button>(sheet,"commit"));
            });
            await Edit(material,null);
            var item=(await db.Call("list",new{status="active",query="发布前检查"})).Rows("items").Single();
            var detail=await db.Call("detail",new{id=item.S("id")});
            Checks.Assert(detail.S("body")==text && detail.Rows("files")[0].S("content")==attachment && detail.S("subtype")=="package","D5 skill files preserve CRLF and LF");
            string note=Path.Combine(parent,"说明.md");
            File.WriteAllText(note,"---\ntitle: 会议资料\n---\n这一期会议需要准备两份资料。\n",new UTF8Encoding(false));
            material=ReadMaterial(note,new string[0]);await IdentifyMaterial(material);
            Checks.Assert(material.S("title")=="会议资料" && material.S("subtype")=="reference" && material.A("scenes").Length==0,"file title without invented scenes");
            string doc=Path.Combine(parent,"短片.docx");
            using(var zip=ZipFile.Open(doc,ZipArchiveMode.Create))
            using(var writer=new StreamWriter(zip.CreateEntry("word/document.xml").Open())){
                writer.Write("<w:document xmlns:w='urn:test'><w:body><w:p><w:r><w:t>我偏好短片中的自然光。</w:t></w:r></w:p></w:body></w:document>");
            }
            material=ReadMaterial(doc,new string[0]);await IdentifyMaterial(material);
            Checks.Assert(material.S("body")=="我偏好短片中的自然光。" && material.S("subtype")=="taste" && material.A("scenes").Length==0,"Word body classified without preset scenes");
            string large=new string('龙',5000)+" 😀\n尾行内容";
            material=new Map{{"kind","memory"},{"subtype","note"},{"title",new string('A',260)},{"body",large}};
            Inspect("导入资料",async sheet=>{
                var box=Checks.Find<TextBox>(sheet,"edit-body");
                box.ScrollToEnd();await Checks.Shot(sheet,"long");
                Checks.Assert(box.Text.Contains("尾行内容") && box.ExtentHeight>box.ViewportHeight && InsideView(box,sheet),"E4 long text can scroll in place");
                sheet.Close();
            });
            await Edit(material,null);
        }
    }
}
