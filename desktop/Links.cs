using System;
using System.Collections.Generic;
using System.Linq;
using System.IO;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using Forms=System.Windows.Forms;
using Map=System.Collections.Generic.Dictionary<string,object>;

namespace Coclon {
    sealed partial class Shell {
        static string Rights(Map link) {
            return link.Yes("canPropose")?(link.Yes("canRead")?"可读、可建议":"仅可建议"):"仅可读";
        }
        static FrameworkElement ListLine(FrameworkElement left,FrameworkElement action,int pad=10) {
            return Col(Space(Apart(left,action),pad,0,pad),Line(0,0));
        }
        static DockPanel LabelIcon(FrameworkElement text,string icon) {
            var dock=new DockPanel();
            dock.Children.Add(Space(IconOf(icon,18,"fade"),0,13,0,4));
            text.VerticalAlignment=VerticalAlignment.Center;
            dock.Children.Add(text);return dock;
        }
        static string LinkScope(Map link) {
            return link.Yes("automatic")?"自动归类":"限定项目";
        }
        string LinkInfo(Map link) {
            if(link.Yes("eventsOnly"))return "全部本机项目  ·  仅提醒";
            if(ReadsContext(link) && !link.Yes("canPropose"))return "跨项目  ·  只读你授权的资料和技能";
            return LinkScope(link)+(link.Yes("automatic")?"":" · "+ProjectName(link.S("projectId")))+"  ·  "+Rights(link);
        }
        static string ReminderStatus(Map link) {
            if(link.Yes("localSession"))return link.N("lastHook")>0?"仅提醒  ·  本机读取  ·  最近输入  "+link.Time("lastHook"):"仅提醒  ·  本机读取  ·  等待新消息";
            if(!link.Yes("discovery"))return "仅工具  ·  未开启提醒";
            if(link.Yes("updateReminder"))return "提醒仍在使用旧版";
            if(link.S("client")=="codex" && link.N("lastHook")==0)
                return "尚未收到输入  ·  请在 Codex 终端用 /hooks 核对授权";
            return (link.Yes("eventsOnly")?"仅提醒  ·  ":Rights(link)+"  ·  ")+(link.Yes("allWorkspaces")?"全部项目":"指定目录")+"  ·  "+
                (link.N("lastHook")>0?"最近输入  "+link.Time("lastHook"):"等待首次输入");
        }
        static bool ReadsContext(Map link) {
            return link.Yes("automatic") && link.Yes("canRead");
        }
        static string ContextStatus(Map reader) {
            return reader.N("lastSeen")>0?"最近连接  "+reader.Time("lastSeen"):"等待客户端连接";
        }
        async Task EnableContext(Map[] choices) {
            var dialog=new Sheet(this,"开启上下文",508,360+choices.Length*36);
            dialog.Add(Heading(dialog.Title),Space(Hint("所选 Agent 可跨项目查找你共享的偏好、资料和技能。查到的内容可能发给该 Agent 使用的模型。"),6,0,15));
            var toggles=new Dictionary<string,CheckBox>();
            foreach(var c in choices) {
                var id=c.S("id");
                var toggle=new CheckBox{Content=c.S("name"),IsChecked=true};
                Id(toggle,"context-"+id);
                toggles.Add(id,toggle);
                string note=c.S("status")=="profile"?"仅发现配置":"";
                if(id=="dsh")note+=(note==""?"":"  ·  ")+"覆盖所有配置档";
                dialog.Add(Space(Apart(toggle,Hint(note)),5,0,6));
            }
            dialog.Add(Line(10,12),Hint("新连接不会自动获得旧资料，也不能提交建议。提醒设置保持原样。"),
                Space(Hint("重启客户端并按提示授权。保存资料时选择「已授权 Agent」。"),6));
            Map[] results=null;
            dialog.Cancel();
            var apply=dialog.ActionButton("开启只读",async()=>{
                var ids=toggles.Where(pair=>pair.Value.IsChecked==true).Select(pair=>pair.Key).ToArray();
                if(ids.Length==0)return;
                results=(await db.Call("enableContext",new{confirm=true,ids})).Rows("results");
                dialog.Done();
            });
            Id(apply,"apply-context");
            foreach(var toggle in toggles.Values) {
                toggle.Checked+=delegate{apply.IsEnabled=true;};
                toggle.Unchecked+=delegate{apply.IsEnabled=toggles.Values.Any(box=>box.IsChecked==true);};
            }
            dialog.ShowDialog();
            if(!dialog.Committed || results==null)return;
            await Reload(true);
            var failed=results.Where(c=>c.S("status")=="failed").Select(c=>c.S("name")+"  "+c.S("error")).ToArray();
            if(failed.Length>0)Warn("以下客户端未开启上下文。\n"+String.Join("\n",failed),this);
            if(results.Any(c=>c.S("status")=="installed"))Say("只读工具已添加。请重启客户端，按提示启用。");
            else if(failed.Length==0)Say("所选 Agent 已有读取权限。");
        }
        async Task EnableReminders(Map[] choices,bool update=false) {
            var names=String.Join("、",choices.Select(c=>c.S("name")));
            string remote=model!=null && model.DecisionSince>0?"\n\n通过隐私筛选的输入（含个人自述）会发给百炼判断。入选片段和相关场景名发给 "+model.Host+" 整理。"+(model.Documents?"匹配时也会发送一篇当前正文。":""):model!=null && model.AutoRoute?"\n\n后台判断项目已启用，筛中的单条建议会自动发给 "+model.Host+"。":"";
            var prompt=update?"更新以下提醒？\n\n"+names+"\n\n只更新已开启的提醒程序，权限和范围保持不变。请重启客户端，并按提示重新审核命令。":
                "为 "+names+" 开启跨项目提醒？\n\n今后各本机项目的新输入会交给可可龙在本机筛选。只在桌面提醒，不回看历史，不给 Agent 添加工具或读取权限。";
            bool localCodex=!update && state.M("recent").Yes("available") && choices.Any(c=>c.S("id")=="codex");
            if(localCodex)prompt+="\n\n"+CodexNotice;
            if(!Confirm(this,prompt+remote,update?"更新提醒":choices.Length==1?"开启提醒":"开启全部提醒"))return;
            var results=(await db.Call(update?"updateReminders":"enableReminders",new{confirm=true,localCodex,ids=choices.Select(c=>c.S("id")).ToArray()})).Rows("results");
            await Reload(true);
            var failed=results.Where(c=>c.S("status")=="failed").Select(c=>c.S("name")+"  "+c.S("error")).ToArray();
            if(failed.Length>0)Warn((update?"以下提醒未更新。\n":"以下客户端未开启提醒。\n")+String.Join("\n",failed),this);
            if(results.Any(c=>c.S("status")!="failed"))
                Say(localCodex && choices.Length==1?"本机读取已开启，无需重启 Codex。":!localCodex && results.Any(c=>c.S("client")=="codex" && c.S("status")!="failed")?
                    "请重启客户端，并在 Codex 的 /hooks 中审核事件。":"请重启客户端，按提示允许输入事件。");
        }
        void DisplayLinks(Map[] clients) {
            var refresh=Go("重新检测",()=>Reload(),"muted","RefreshCw");
            Id(refresh,"rescan");
            header.Children.Add(Apart(Heading("连接与项目",28),refresh));
            var links=state.Rows("links");
            var found=clients.Where(c=>c.S("status")!="missing").ToArray();
            var pending=found.Where(c=>!links.Any(l=>l.S("client")==c.S("id") && l.Yes("allWorkspaces") && l.Yes("installed"))).ToArray();
            var readers=found.Where(c=>!links.Any(l=>l.S("client")==c.S("id") && ReadsContext(l))).ToArray();
            var title=Heading("本机 Agent",18);
            var outdated=links.Where(l=>l.Yes("updateReminder")).ToArray();
            if(outdated.Length>0 || pending.Length>0 || readers.Length>0) {
                var actions=Row(title);
                if(outdated.Length>0) {
                    var update=Go("更新提醒",()=>EnableReminders(outdated,true));
                    Id(update,"update-reminders");
                    actions.Children.Add(Space(update,0,0,0,16));
                }
                if(pending.Length>0) {
                    var enable=Go("开启全部提醒",()=>EnableReminders(pending),outdated.Length>0?"outline":"main");
                    Id(enable,"enable-reminders");
                    actions.Children.Add(Space(enable,0,0,0,16));
                }
                if(readers.Length>0) {
                    var enable=Go("开启上下文",()=>EnableContext(readers),actions.Children.Count==1?"main":"outline");
                    Id(enable,"enable-context");
                    actions.Children.Add(Space(enable,0,0,0,10));
                }
                view.Children.Add(Space(actions,19,0,4));
                view.Children.Add(Space(Hint(readers.Length>0?"提醒只发给你。开启上下文后，Agent 可按需读取你共享的资料。":
                    outdated.Length>0?"让已开启的提醒使用新版识别规则。":"只在桌面提醒，不在对话里打断你。"),0,0,8));
            } else view.Children.Add(Space(title,27,0,8));
            foreach(var link in links) {
                bool paired=!link.Yes("discovery") && links.Any(l=>l.S("client")==link.S("client") && l.Yes("allWorkspaces"));
                bool offer=link.S("client")=="codex" && link.Yes("eventsOnly") && !link.Yes("localSession") && state.M("recent").Yes("available");
                var client=found.FirstOrDefault(c=>c.S("id")==link.S("client"));
                if(client!=null) {
                    var reminder=links.FirstOrDefault(l=>l.S("client")==link.S("client") && l.Yes("eventsOnly") && l.Yes("allWorkspaces"));
                    var reader=links.FirstOrDefault(l=>l.S("client")==link.S("client") && ReadsContext(l) && !l.Yes("canPropose") &&
                        l.S("name")==client.S("name")+" · 上下文" && l.Yes("installed"));
                    if(reminder!=null && reader!=null) {
                        if(link==reader)continue;
                        if(link==reminder) {
                            var status=offer?"提醒可切换为本机读取":reminder.S("client")=="codex" && !reminder.Yes("localSession") &&
                                !reminder.Yes("updateReminder") && reminder.N("lastHook")==0?"提醒待授权":ReminderStatus(reminder).Replace("仅提醒  ·  ","");
                            var summary=Col(One(client.S("name"),15,"ink",true),One("上下文只读  ·  "+ContextStatus(reader)+"  ·  "+status,13,"fade"));
                            var settings=Go("管理提醒",()=>ManageLink(reminder),"muted");
                            var access=Go("管理上下文",()=>ManageLink(reader),"muted","ChevronRight");
                            Id(settings,"manage-"+reminder.S("id"));Id(access,"manage-"+reader.S("id"));
                            var actions=Row(settings,access);
                            if(offer){
                                var local=Go("开启本机读取",LocalCodex,"outline");Id(local,"enable-local-codex");
                                actions.Children.Insert(0,local);
                            }
                            view.Children.Add(ListLine(LabelIcon(summary,"Plug"),actions,13));
                            continue;
                        }
                    }
                }
                var lines=Col(One(link.S("name"),15,"ink",true),
                    One(paired?"资料工具  ·  "+Rights(link):offer?"可切换为本机读取，无需终端授权":
                        ReadsContext(link)&&!link.Yes("canPropose")?"上下文只读  ·  "+ContextStatus(link):
                        !link.Yes("discovery")?Rights(link)+"  ·  未开启提醒":ReminderStatus(link),13,"fade"));
                var manage=Go("管理",()=>ManageLink(link),"muted","ChevronRight");
                Id(manage,"manage-"+link.S("id"));
                if(offer){
                    var local=Go("开启本机读取",LocalCodex,"outline");Id(local,"enable-local-codex");
                    view.Children.Add(ListLine(LabelIcon(lines,"Bell"),Row(local,manage),13));
                }else if(client!=null && pending.Contains(client) && !link.Yes("discovery") &&
                     link==links.First(l=>l.S("client")==client.S("id"))) {
                    var add=Go("开启提醒",()=>EnableReminders(new[]{client}),"outline");
                    Id(add,"connect-"+client.S("id"),"为 "+client.S("name")+" 开启提醒");
                    view.Children.Add(ListLine(LabelIcon(lines,"Plug"),Row(add,manage),13));
                }else view.Children.Add(ListLine(LabelIcon(lines,link.Yes("eventsOnly")?"Bell":"Plug"),manage,13));
            }
            foreach(var c in found.Where(c=>!links.Any(l=>l.S("client")==c.S("id")))) {
                string id=c.S("id");
                var lines=Col(One(c.S("name"),15,"ink",true),One(c.S("status")=="application"?"已检测到":"发现本机配置",13,"fade"));
                var add=Go("开启提醒",()=>EnableReminders(new[]{c}),"outline");
                Id(add,"connect-"+id,"为 "+c.S("name")+" 开启提醒");
                view.Children.Add(ListLine(LabelIcon(lines,"Bell"),add,13));
            }
            if(links.Length==0 && found.Length==0)
                view.Children.Add(Space(Hint("未发现本机客户端。仍可手动选择，或安装后重新检测。"),8,0,7));
            var connect=Go("资料工具（可选）",NewLink,"plain","Plus");
            Id(connect,"new-link");
            view.Children.Add(Space(AtLeft(connect),9,0,13));
            var create=Go("新建项目",()=>ProjectEditor(null),"plain","FolderPlus");
            Id(create,"new-project");
            var projects=Col(Apart(Hint("每条建议自动归类，确认时可调整。"),create));
            foreach(var p in state.Rows("projects")) {
                string projectId=p.S("id");
                var isDefault=projectId==DefaultProject;
                var action=Go("",()=>ProjectEditor(p),"muted","Pencil");
                Id(action,"edit-project-"+projectId,"编辑项目 "+p.S("name"));action.ToolTip="编辑项目";
                var right=Row();
                if(isDefault) right.Children.Add(Space(Txt("默认",13,"pine"),0,16));
                else right.Children.Add(Go("设为默认",async()=>{
                    await db.Call("settings",new{lastProject=projectId});
                    await Reload(true);Say("已设为默认项目");
                },"muted"));
                right.Children.Add(action);
                projects.Children.Add(ListLine(LabelIcon(One(p.S("name"),15,"ink",true),"Folder"),right,7));
            }
            view.Children.Add(Fold("项目管理",projects,false,"Folder"));
        }
        async Task ProjectEditor(Map projectInfo) {
            bool add=projectInfo==null;
            var dialog=new Sheet(this,add?"新建项目":"编辑项目",486,325);
            var name=Input(projectInfo.S("name"),"例如，短片计划",80);
            Id(name,"project-name");
            name.TextChanged+=delegate{dialog.Error.Visibility=Visibility.Collapsed;};
            dialog.Add(Heading(dialog.Title),Field("项目名称",name),Space(Hint("项目用于整理资料，同一个 Agent 可以参与多个项目。"),10));
            dialog.Cancel();
            var commit=dialog.ActionButton(add?"创建项目":"保存",async()=>{
                if(add)await db.Call("project",new{name=name.Text});
                else await db.Call("renameProject",new{id=projectInfo.S("id"),name=name.Text});
                dialog.Done();
            });
            Id(commit,"save-project");commit.IsDefault=true;
            dialog.Loaded+=delegate{name.Focus();name.SelectAll();};
            dialog.ShowDialog();
            if(dialog.Committed){await Reload(true);Say(add?"已创建并设为默认项目":"项目名称已更新");}
        }
        async Task ManageLink(Map link) {
            var dialog=new Sheet(this,"管理连接",546,481);
            var id=link.S("id");
            dialog.Add(Heading(link.S("name")),Space(Hint(LinkInfo(link)),3),Line(17,12));
            if(!link.Yes("eventsOnly"))dialog.Add(Txt("资料工具",14,"ink",true),
                Space(Hint(link.N("lastSeen")>0?"最近连接  "+link.Time("lastSeen"):"尚未连接。请重启客户端并核对连接是否启用。"),4));
            if(ReadsContext(link) && !link.Yes("canPropose"))dialog.Add(Space(Hint("只读工具不会继承此前的授权名单。请在保存时选择「已授权 Agent」并核对读者。"),8));
            if(link.Yes("discovery"))dialog.Add(Space(Txt("自动发现",14,"ink",true),13),
                Space(Hint(ReminderStatus(link)),4));
            if(link.Yes("localSession"))dialog.Add(Space(Hint("只读新消息，最近一轮在「上一条」中保留 30 分钟。撤销连接会停止读取并清空临时预览。"),4));
            else if(link.Yes("discovery") && link.N("lastHook")==0)dialog.Add(Space(Hint(SetupHint(link.S("client"),true)),4));
            if(link.S("folder")!="")dialog.Add(Space(Hint(Bundle.Isolated?"临时工作目录":link.S("folder")),4));
            if(link.Yes("canRead") && link.Join("scenes")!="")dialog.Add(Space(Txt("跨项目场景",14,"ink",true),13),Hint(link.Join("scenes")));
            var detach=new CheckBox{Content="同时移除可可龙添加的配置",IsChecked=true,Visibility=link.Yes("installed")&&!link.Yes("localSession")?Visibility.Visible:Visibility.Collapsed};
            dialog.Add(Space(detach,20),Space(Hint("撤销可阻止后续访问。已发送的内容无法收回。"),7));
            string note="已撤销连接";
            var revoke=dialog.ActionButton("撤销连接",async()=>{
                if(!Confirm(dialog,"撤销后，这个连接将立即无法继续读取和提交。已保存的资料不受影响。","撤销连接"))return;
                if(link.Yes("installed") && detach.IsChecked==true) {
                    try {await db.Call("detachClient",new{id,confirm=true});}
                    catch {note="授权已撤销，但配置文件有变化，请手动移除 coclon_"+id.Substring(0,8)+"。";}
                }
                await db.Call("revoke",new{id});
                dialog.Done();
            },"danger",null,true);
            Id(revoke,"revoke");
            dialog.Cancel("完成");dialog.ShowDialog();
            if(dialog.Committed){await Reload(true);Say(note);}
        }
        static string SetupHint(string client,bool discover) {
            if(client=="dsh")return "连接适用于所有配置档。重启 DeepSeek Harness 后生效。";
            if(!discover)return "重启客户端后，按提示启用连接。";
            switch(client) {
                case "codex":return "在终端运行 codex，输入 /hooks。核对可可龙的 UserPromptSubmit 和 Stop 两项后选择信任，再打开新对话。";
                case "claude":return "重启 Claude Code，按提示确认连接和事件权限。";
                case "cursor":return "重启 Cursor 并允许连接。多目录窗口仅支持跨项目单条提醒。";
                case "hermes":return "将启用本机插件。重启 Hermes 后，在命令行中使用。";
                default:return "请检查客户端授权和工作目录。";
            }
        }
        Task NewLink() {return NewLink("");}
        async Task NewLink(string requested) {
            var win=new Sheet(this,"连接 Agent",553,553);
            var client=Select(new Choice[0]);
            var labels=new Dictionary<string,string>{{"other","其他 MCP 客户端"}};
            var status=Hint("正在检测本机客户端…");
            Func<Task> scan=async()=>{
                var clients=(await db.Call("detectClients")).Rows("clients");
                string preferred=KeyOf(client)==""?requested:KeyOf(client);
                var ordered=clients.OrderBy(c=>c.S("status")=="application"?0:c.S("status")=="profile"?1:2).ToArray();
                int count=ordered.Count(c=>c.S("status")!="missing");
                status.Text=count>0?"本机发现 "+count+" 个客户端或配置":"未检测到客户端，可手动选择";
                client.Items.Clear();
                foreach(var c in ordered) {
                    labels[c.S("id")]=c.S("name");
                    string suffix=c.S("status")=="profile"?"  ·  发现配置":c.S("status")=="application"?"  ·  已检测到":"";
                    client.Items.Add(new Choice(c.S("id"),c.S("name")+suffix));
                }
                client.Items.Add(new Choice("other","其他 MCP 客户端"));
                client.SelectedIndex=Math.Max(0,client.Items.Cast<Choice>().ToList().FindIndex(c=>c.Key==preferred));
            };
            await scan();
            var refresh=Go("重新检测",scan,"muted","RefreshCw");Id(refresh,"rescan-clients");
            var name=Input("","留空使用客户端名称",80);
            var canRead=new CheckBox{Content="读取我明确共享给 Agent 的内容",IsChecked=true};
            var canPropose=new CheckBox{Content="允许 Agent 主动提交建议",IsChecked=false};
            var hook=new CheckBox{Content="跨项目发现值得保留的新输入"};
            var note=Hint("");
            var folder=Input("","留空覆盖所有本机项目，可选填限定目录",1024);
            folder.TextChanged+=delegate{win.Error.Visibility=Visibility.Collapsed;};
            var choose=Btn("选择",()=>{
                using(var f=new Forms.FolderBrowserDialog{Description="选择允许处理新输入的工作目录",ShowNewFolderButton=false}){
                    if(f.ShowDialog()==Forms.DialogResult.OK) folder.Text=f.SelectedPath;
                }
            },"outline","FolderOpen");
            var field=Space(Apart(folder,Space(choose,0,0,0,7)),7);
            var scenes=Input("","默认不共享其他项目的内容",860);
            var sceneField=SceneField(scenes,"允许跨项目读取的场景");
            var extras=Col(field,Field("连接名称",name),sceneField);
            Id(client,"client","客户端");Id(canRead,"link-read");Id(canPropose,"link-propose");Id(hook,"link-hook");
            Id(folder,"link-folder");Id(scenes,"link-scenes");
            Action changed=()=>{
                bool enabled=canPropose.IsChecked==true&&KeyOf(client)!="other";
                hook.IsEnabled=enabled;
                if(!enabled)hook.IsChecked=false;
                field.Visibility=hook.IsChecked==true?Visibility.Visible:Visibility.Collapsed;
                note.Text=KeyOf(client)=="other"?"这个客户端仅使用 MCP 工具。":
                  model!=null && model.DecisionSince>0?"百炼接收过滤后的新输入，入选后再交给整理接口。":"仅在本机筛选，项目自动判断，不回看历史。";
                sceneField.IsEnabled=canRead.IsChecked==true;
                win.Height=Math.Min(SystemParameters.WorkArea.Height-40,hook.IsChecked==true?614:553);
            };
            client.SelectionChanged+=delegate{changed();};
            foreach(var toggle in new[]{canPropose,canRead,hook}){
                toggle.Checked+=delegate{changed();};
                toggle.Unchecked+=delegate{changed();};
            }
            changed();
            win.Add(Heading("连接 Agent",24),Space(Apart(status,refresh),9),
                Space(client,6),Space(Hint("把资料工具交给 Agent。只需要桌面提醒时无需设置。"),7),
                Space(canRead,24,0,9),canPropose,Line(14,10),hook,Space(note,5,0,0,26),
                Fold("更多选项",extras));
            Map config=null;
            win.Cancel();
            var next=win.ActionButton("下一步",async()=>{
                config=await db.Call("connect",new{
                    client=KeyOf(client),automatic=true,name=String.IsNullOrWhiteSpace(name.Text)?labels[KeyOf(client)]:name.Text.Trim(),
                    canRead=canRead.IsChecked==true,canPropose=canPropose.IsChecked==true,scenes=Tags(scenes.Text),
                    folder=hook.IsChecked==true?folder.Text.Trim():"",
                    allWorkspaces=hook.IsChecked==true && String.IsNullOrWhiteSpace(folder.Text)
                });
                win.Done();
            });
            Id(next,"grant");
            win.ShowDialog();
            if(config==null)return;
            bool accepted=false;
            Exception error=null;
            try {
                string rights=canRead.IsChecked==true?(canPropose.IsChecked==true?"可读、可建议":"仅可读"):"仅可建议";
                string noteText="自动归类  ·  "+rights;
                if(canRead.IsChecked==true && Tags(scenes.Text).Length>0)noteText+="  ·  "+scenes.Text;
                accepted=SetupDialog(config,KeyOf(client),labels[KeyOf(client)],noteText);
            }catch(Exception ex){error=ex;}
            await db.Call("cancelSetup");
            if(!accepted)await db.Call("revoke",new{id=config.S("id")});
            await ShowPage("links");
            if(error!=null)throw new InvalidOperationException(Entry.FailText(error));
            if(accepted)Say("连接已创建。请重启客户端，并在客户端内审核所需权限。");
        }
        bool SetupDialog(Map config,string client,string label,string info){
            bool codex=client=="codex", auto=config.S("root")!="", withHooks=config.S("hooks")!="";
            bool discovery=config.Yes("discovery");
            var win=new Sheet(this,"接入 "+label,555,auto?(discovery?465:405):438);
            win.Add(Heading(win.Title),Space(Hint(info),5));
            if(auto) {
                bool all=config.Yes("allWorkspaces");
                win.Add(Space(Txt(all?"仅筛选今后的新输入，保存前由你确认。":discovery?"仅在所选目录自动发现。其他目录也能使用已授权的工具。":"仅接入工具，不自动识别输入。",15,"ink"),23),
                    Space(Hint(Bundle.Isolated?"临时体验只写入隔离目录，退出后清理。":SetupHint(client,discovery)),6));
                if(discovery && model!=null && model.AutoRoute)win.Add(Space(Hint("已启用后台判断项目，筛中的单条建议会自动发给 "+model.Host+"。"),5));
                if(client=="hermes" && !Bundle.Isolated) {
                    var profile=new DirectoryInfo(config.S("root"));
                    string name=profile.Parent!=null && profile.Parent.Name=="profiles"?profile.Name:"默认";
                    win.Add(Space(Hint("Hermes 配置档  ·  "+name),5));
                }
                if(discovery)win.Add(Space(Box(LabelIcon(Txt(all?"所有本机项目  ·  自动归类":Bundle.Isolated?"临时工作目录":config.S("folder"),14),all?"Bell":"FolderOpen"),"soft",11),16,0,6));
                var changes=Col(Hint(Bundle.Isolated?"临时配置目录":config.S("root")));
                foreach(var file in config.A("files"))
                    changes.Children.Add(Space(LabelIcon(Txt(Convert.ToString(file),13),"FileText"),6));
                changes.Children.Add(Space(Hint("将合并到个人配置，保留其他连接。"),8));
                win.Add(Fold("查看配置变更",changes));
            }
            var formats=new List<Choice>();
            if(codex)formats.Add(new Choice("codex","Codex · config.toml"));
            if(client=="claude"||client=="cursor")formats.Add(new Choice("json",label+" · 连接"));
            if(withHooks)formats.Add(new Choice("hooks",label+" · 输入事件"));
            if(client=="other")formats.Add(new Choice("json","通用 JSON"));
            formats.Add(new Choice("entry","单个 MCP 服务"));
            var select=Select(formats);
            Id(select,"copy-type","配置格式");
            var destination=Hint("");
            var code=ReadOnly("",127);code.FontFamily=new FontFamily("Consolas, Microsoft YaHei UI");code.FontSize=12;
            Id(code,"connection-text","连接配置，含密钥");
            DataObject.AddCopyingHandler(code,(s,e)=>ExcludeFromHistory(e.DataObject));
            code.IsVisibleChanged+=delegate{
                code.Text=code.IsVisible?config.S(KeyOf(select)):"";
                if(code.IsVisible)win.Height=Math.Min(SystemParameters.WorkArea.Height-36,auto?754:558);
            };
            var copied=Hint("");
            Action update=()=>{
                copied.Text="";code.Text=code.IsVisible?config.S(KeyOf(select)):"";
                destination.Text=KeyOf(select)=="codex"?"添加至个人 config.toml 末尾。":
                  KeyOf(select)=="hooks"?(client=="claude"?"合并到个人 .claude/settings.json 的 hooks 配置。":"合并到个人 hooks.json，启动后审核事件权限。"):
                  KeyOf(select)=="entry"?"以 "+config.S("name")+" 为服务名，添加到客户端的 mcpServers。":
                  "在客户端的私有配置中合并 mcpServers，保留其他服务。";
            };
            select.SelectionChanged+=delegate{update();};update();
            var copy=Btn("复制配置",()=>{
                try{Copy(config.S(KeyOf(select)));copied.Text="已复制，请粘贴到客户端。";}catch(Exception ex){win.Fail(Entry.FailText(ex));}
            },auto?"outline":"main","Copy");
            var accept=Btn("已手动配置",win.Done,auto?"accent":"main");
            Id(accept,"accept-manual");
            var manual=Col(Space(Hint("配置含连接密钥，仅显示一次。请勿公开或覆盖原有设置。"),auto?8:20),
                Space(Apart(select,Space(copy,0,0,0,9)),15),Space(destination,8),
                Fold("查看配置",Space(code,6)),Space(copied,6));
            if(auto) {
                manual.Children.Add(Space(Right(accept),5));
                if(client!="hermes"&&client!="dsh")win.Add(Fold("手动配置",manual));
            } else win.Add(manual);
            win.Cancel("取消并撤销");
            if(!auto)win.Footer.Children.Add(Space(accept,0,0,0,9));
            if(auto) {
                var apply=win.ActionButton(Bundle.Isolated?"模拟写入":"确认接入",async()=>{
                    await db.Call("installClient",new{id=config.S("id"),root=config.S("root"),confirm=true});
                    win.Done();
                });
                Id(apply,"install-client");
            }
            win.ShowDialog();
            code.Clear();
            return win.Committed;
        }
    }
}
