using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;
using Map=System.Collections.Generic.Dictionary<string,object>;

namespace Coclon {
    sealed partial class Shell : Surface {
        readonly Bridge db;
        readonly Grid workspace=new Grid();
        bool ready;
        Map state;
        string page="pending";
        string scene="", project="", category="", query="";
        long epoch, listSerial;
        readonly DockPanel sidebar=new DockPanel();
        readonly DockPanel contentPanel=new DockPanel();
        readonly StackPanel view=Col();
        readonly StackPanel header=Col();
        readonly ScrollViewer scroll;
        readonly Border feedback=Box(null,"ink",10,10);
        readonly DispatcherTimer hideMessage=new DispatcherTimer{Interval=TimeSpan.FromSeconds(7)};
        TextBox search;
        bool loading;
        bool filtersOpen;
        bool shortWindow;
        int offset;
        bool exiting;
        const int PageSize=20;
        // Reuse unchanged controls while filtering a list. A page or library
        // reload clears source labels, permissions and captured callbacks.
        readonly Dictionary<string,UIElement> recordRows=new Dictionary<string,UIElement>();
        const string IdentityFilter="personal";
        readonly DispatcherTimer typing=new DispatcherTimer{Interval=TimeSpan.FromMilliseconds(115)};
        Map Settings { get {return state.M("settings");} }
        string DefaultProject { get {return Settings.S("lastProject");} }
        string Subtype(string kind,string key) {
            string result=state.M("subtypes").M(kind).S(key);
            return result!=""?result:Kind(kind);
        }
        string ProjectName(string id) {
            var p=state.Rows("projects").FirstOrDefault(v=>v.S("id")==id);
            return p==null?"日常":p.S("name");
        }
        IEnumerable<Choice> Projects() {return state.Rows("projects").Select(p=>new Choice(p.S("id"),p.S("name")));}
        IEnumerable<Choice> All(string label,IEnumerable<Choice> options) {
            return new []{new Choice("",label)}.Concat(options);
        }
        public Shell(Bridge client) {
            db=client;
            Title="可可龙"+(Bundle.Isolated?"  ·  临时体验":"");
            WindowStartupLocation=WindowStartupLocation.CenterScreen;
            Width=Math.Min(1060,SystemParameters.WorkArea.Width-32);
            Height=Math.Min(754,SystemParameters.WorkArea.Height-30);
            MinWidth=Math.Min(900,Width);MinHeight=Math.Min(550,Height);
            var root=workspace;
            var layout=new DockPanel();
            var left=Box(sidebar,"nav",0,0);
            left.Padding=new Thickness(15,25,15,17);
            left.Width=203;left.BorderBrush=B("line");left.BorderThickness=new Thickness(0,0,1,0);
            DockPanel.SetDock(left,Dock.Left);layout.Children.Add(left);
            DockPanel.SetDock(header,Dock.Top);
            header.Margin=new Thickness(34,25,34,0);
            contentPanel.Children.Add(header);
            scroll=Scroll(Space(view,2,33,48,34));
            contentPanel.Children.Add(scroll);
            layout.Children.Add(contentPanel);
            root.Children.Add(layout);
            feedback.HorizontalAlignment=HorizontalAlignment.Center;
            feedback.VerticalAlignment=VerticalAlignment.Bottom;
            feedback.Visibility=Visibility.Collapsed;
            feedback.Margin=new Thickness(0,0,0,24);
            feedback.MaxWidth=620;
            root.Children.Add(feedback);
            var opening=Col(Logo(52),Space(Txt("正在打开本机资料…",14),17));
            opening.HorizontalAlignment=HorizontalAlignment.Center;
            opening.VerticalAlignment=VerticalAlignment.Center;
            var openingPanel=new Grid();openingPanel.Children.Add(opening);
            Id(openingPanel,"opening","正在打开本机资料");Content=openingPanel;
            SizeChanged+=delegate{
                bool compact=ActualHeight<666;
                if(compact!=shortWindow){shortWindow=compact;if(state!=null)Sidebar();}
            };
            hideMessage.Tick+=delegate{feedback.Visibility=Visibility.Collapsed;hideMessage.Stop();};
            typing.Tick+=async delegate{typing.Stop();await Guard(()=>LoadRows(true));};
            Shortcut(this,Key.N,async()=>{if(ready && IsEnabled)await Guard(()=>Edit(null,null));});
            PreviewKeyDown+=async delegate(object s,KeyEventArgs e){
                if(!ready)return;
                if(Keyboard.Modifiers==ModifierKeys.Control && e.Key==Key.F) {
                    e.Handled=true;
                    if(search!=null){search.Focus();search.SelectAll();}
                    else await Guard(async ()=>{await ShowPage("memory");search.Focus();});
                }else if(e.Key==Key.F5){
                    e.Handled=true;await Guard(()=>Reload());
                }else if(e.Key==Key.Escape && search!=null && search.IsKeyboardFocused) {
                    search.Clear(); Keyboard.ClearFocus(); e.Handled=true;
                }
            };
            Closing+=delegate(object sender,System.ComponentModel.CancelEventArgs e){
                if(!exiting){e.Cancel=true;Hide();AfterHide();}
            };
        }
        public async Task Start(Map initial) {
            ReadModel();
            await ResetSemantic();
            await Reload(false,initial);
            StartTray();
            Content=workspace;ready=true;
            if(!IsVisible)AfterHide();
        }
        public void Stop() {
            exiting=true; DisableRunningModel();StopTray();typing.Stop();hideMessage.Stop();
        }
        public void BringBack() {
            if(exiting)return;
            if(!IsVisible)Show();
            if(WindowState==WindowState.Minimized)WindowState=WindowState.Normal;
#if !CHECK
            Activate();
            var active=OwnedWindows.Cast<Window>().FirstOrDefault(w=>w.IsVisible);
            if(active!=null)active.Activate();
#endif
        }
        async Task Guard(Func<Task> task) {
            if(exiting)return;
            try { await task(); } catch(Exception e){
#if CHECK
                throw new Exception("界面回调失败",e);
#else
                if(IsVisible) Warn(Entry.FailText(e),this);
#endif
            }
        }
        void Say(string text,string option=null,Func<Task> apply=null) {
            if((!IsVisible || fromAlert || WindowState==WindowState.Minimized) && !exiting && apply!=null && option=="撤销"){
                Receipt(text,option,apply);
                return;
            }
            var note=Txt(text,13,"white");note.MaxWidth=410;
            var line=Row(Space(note,0,14,0,10));
            if(apply!=null)line.Children.Add(Go(option,async ()=>{feedback.Visibility=Visibility.Collapsed;await apply();},"accent"));
            feedback.Child=line;feedback.Visibility=Visibility.Visible;
            hideMessage.Stop();hideMessage.Start();
        }
        Button Nav(string key,string symbol) {
            bool selected=page==key;
            string color=selected?"warm":"ink";
            var label=One(Kind(key),14,color,selected);
            var row=Row(Space(IconOf(symbol,18,selected?"warm":"fade"),0,11),label);
            long count=state.M("tally").N(key);
            var number=One(count>0 ? count.ToString():"",12,selected?"warm":"fade");
            var b=Btn("",async ()=>await Guard(()=>ShowPage(key)));
            b.Content=Apart(row,number); b.HorizontalContentAlignment=HorizontalAlignment.Stretch;
            b.Height=shortWindow?36:42;b.Margin=new Thickness(0,shortWindow?0:2,0,shortWindow?0:2);
            b.Background=B(selected?"warmSoft":"none");
            Id(b,"nav-"+key,Kind(key));
            return b;
        }
        void Sidebar() {
            sidebar.Children.Clear();
            var bottom=Col(Nav("links","Plug"),Nav("settings","Settings2"));
            var muted=!Settings.Yes("alerts") || Settings.N("pausedUntil")>DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            bool linked=state.Rows("links").Any(l=>l.Yes("discovery") && l.Yes("canPropose"));
            var last=state.Rows("links").Where(l=>l.Yes("discovery") && l.N("lastHook")>0).OrderByDescending(l=>l.N("lastHook")).FirstOrDefault();
            var label=Paused?"采集已暂停":!linked?"未接入 Agent":state.M("recent").Yes("offline")?"读取异常":muted?"仅静音":last==null?"等待新消息":"上次接收 "+last.Time("lastHook").Replace("今天 ","");
            var flag=Tiny(label,async ()=>await Guard(()=>linked||Paused?ToggleCapture():ShowPage("links")),Paused||muted?"BellOff":"Bell");
            Id(flag,"capture-status",label);
            flag.ToolTip=Paused?"恢复采集和发送，不补读历史":linked?"暂停采集和发送":"连接 Agent";
            bottom.Children.Add(Space(AtLeft(flag),shortWindow?3:12,0,0,4));
            DockPanel.SetDock(bottom,Dock.Bottom);sidebar.Children.Add(bottom);
            var brand=Row(Logo(37),Space(Col(Txt("可可龙",18,"ink",true),One("COCLON  LOCAL",10,"fade",true)),0,0,0,11));
            bool canReview=!Paused && (state.M("recent").Yes("enabled") || state.M("recent").Yes("other"));
            var add=Btn("记一笔",async ()=>await Guard(()=>Edit(null,null)),"muted","Plus");
            add.Content=Apart(Row(Space(IconOf("Plus",17,"fade"),0,7),One("记一笔",14,"ink",false)),One("Ctrl+N",12,"fade"));
            add.HorizontalContentAlignment=HorizontalAlignment.Stretch;add.Height=40;
            Id(add,"compose","记一笔");
            int gap=shortWindow?6:13;
            var recent=Go("上一条",LastMessage,canReview?"main":"muted","History");
            recent.HorizontalContentAlignment=HorizontalAlignment.Left;
            Id(recent,"last-message");
            var main=Col(Space(brand,0,0,shortWindow?12:23,10),Space(recent,0,0,shortWindow?4:6),add,Nav("pending","Inbox"),Line(gap,gap),
                Nav("judgment","Notebook"),Nav("memory","LibraryBig"),Nav("skill","PenTool"),
                Line(gap,gap),Nav("archived","Archive"));
            sidebar.Children.Add(Scroll(main));
        }
        async Task ShowPage(string key) {
            expandSkills=false;
            scene=project=query=category="";
            page=key;offset=0;filtersOpen=false;
            await Reload();
        }
        async Task Reload(bool keepScroll=false,Map initial=null) {
            long id=++epoch;
            typing.Stop();
            double before=keepScroll?scroll.VerticalOffset:0;
            var latest=initial??await db.Call("state");
            if(id!=epoch || exiting)return;
            var clients=page=="links"?await db.Call("detectClients"):null;
            if(id!=epoch || exiting)return;
            recordRows.Clear();
            state=latest;Sidebar();UpdateTray();
            header.Children.Clear();view.Children.Clear();search=null;
            if(page=="settings") DisplaySettings();
            else if(page=="links") DisplayLinks(clients.Rows("clients"));
            else {BuildListHeader();await LoadRows(false);}
            if(id==epoch)scroll.ScrollToVerticalOffset(before);
        }
        void BuildListHeader() {
            loading=true;
            search=Input(query,"搜索本页",300);
            Id(search,"search","搜索本页");search.Width=180;
            search.TextChanged+=delegate {
                if(loading)return;
                query=search.Text;typing.Stop();typing.Start();
            };
            var glass=Space(IconOf("Search",16),0,0,0,11);
            glass.HorizontalAlignment=HorizontalAlignment.Left;glass.IsHitTestVisible=false;
            search.Padding=new Thickness(34,7,9,7);
            var searchWrap=new Grid();
            searchWrap.Children.Add(search);searchWrap.Children.Add(glass);
            var toolbar=Row(searchWrap);
            var h=Heading(Kind(page),28);
            header.Children.Add(Apart(h,toolbar));
            var scenes=Select(All("所有场景",state.A("scenes").Select(v=>new Choice(v.ToString(),v.ToString()))),scene);
            scenes.Width=150;
            bool mixed=page=="judgment"||page=="pending"||page=="archived";
            var places=mixed?new[]{new Choice(IdentityFilter,"本人资料")}.Concat(Projects()):Projects();
            var folders=Select(All(mixed?"全部资料":"所有项目",places),project);folders.Width=157;
            var categories=Select(All("全部类型",Kinds.Contains(page)?
                state.M("subtypes").M(page).Select(v=>new Choice(v.Key,v.Value.ToString())):
                Kinds.Select(k=>new Choice(k,Kind(k)))),category);
            categories.Width=145;
            Id(scenes,"sceneFilter","场景筛选");Id(folders,"projectFilter","项目筛选");Id(categories,"typeFilter","类型筛选");
            Button filter=null;
            Action updateFilter=()=>{
                bool active=scene!=""||project!=""||category!="";
                filter.Background=B(active?"leaf":"none");
                filter.Content=Row(Space(IconOf("ListFilter",16,active?"pine":"fade"),0,7),One(active?"已筛选":"筛选",13.5,active?"pine":"fade"));
                scenes.IsEnabled=project!=IdentityFilter;
            };
            SelectionChangedEventHandler changed=async delegate{
                if(loading)return;
                project=KeyOf(folders);scene=KeyOf(scenes);category=KeyOf(categories);
                if(project==IdentityFilter && scene!=""){
                    loading=true;scene="";scenes.SelectedIndex=0;loading=false;
                }
                updateFilter();
                await Guard(()=>LoadRows(true));
            };
            folders.SelectionChanged+=changed;scenes.SelectionChanged+=changed;categories.SelectionChanged+=changed;
            var reset=Tiny("重置",async ()=>await Guard(()=>ShowPage(page)));
            var filterLine=Space(Row(folders,Space(scenes,0,0,0,10),Space(categories,0,9,0,10),reset),17);
            bool filtered=scene!=""||project!=""||category!="";
            filterLine.Visibility=filtersOpen?Visibility.Visible:Visibility.Collapsed;
            filter=Tiny(filtered?"已筛选":"筛选",delegate{
                filtersOpen=!filtersOpen;
                filterLine.Visibility=filtersOpen?Visibility.Visible:Visibility.Collapsed;
            },"ListFilter",filtered?"accent":"muted");
            Id(filter,"filter","筛选");
            updateFilter();
            if(state.M("tally").N(page)>0 || filtered)toolbar.Children.Add(Space(filter,0,0,0,10));
            header.Children.Add(filterLine);
            header.Children.Add(Line(18,0));
            loading=false;
        }
        async Task LoadRows(bool reset) {
            if(page=="settings" || page=="links")return;
            long id=++listSerial, tab=epoch;
            bool typed=Kinds.Contains(page);
            if(reset)offset=0;
            var result=await db.Call("list",new{status=typed?"active":page,kind=typed?page:category,
                subtype=typed?category:"",projectId=project==IdentityFilter?"":project,personalOnly=project==IdentityFilter,scene,query,offset,limit=PageSize});
            if(id!=listSerial||tab!=epoch||exiting)return;
            if(offset>0 && result.N("count")<=offset){offset=(int)(Math.Max(0,result.N("count")-1)/PageSize)*PageSize;await LoadRows(false);scroll.ScrollToTop();return;}
            Map detected=null;
            if(page=="skill" && Settings.Yes("skillDiscovery") && offset==0 && category=="" && scene=="" && project==""){
                detected=await db.Call("discoverSkills",new{viewed=query==""});
                if(id!=listSerial||tab!=epoch||exiting)return;
            }
            if(reset)scroll.ScrollToTop();
            view.Children.Clear();
            if(page=="pending" && readyGroup!=null && offset==0 && scene=="" && project=="" && category=="" && query==""){
                var suggestion=readyGroup;
                var button=Go("整理并查看",()=>OrganizeAndOpen(suggestion),"main");
                Id(button,"organize-group","整理并查看");
                view.Children.Add(Space(Apart(Col(Txt("有个习惯值得记住吗？"),Hint("3 条相关输入，点击整理才会发给模型。线索最多保留 30 分钟。")),button),17,0,17));
                if(result.N("count")==0)return;
                view.Children.Add(Line(0,0));
            }
            if(detected!=null) {
                ShowDiscovered(detected,result.N("count")>0);
                if(result.N("count")==0 && (query!="" || detected.Rows("skills").Length>0))return;
            }
            if(result.N("count")==0) {
                if(project!="" || scene!="" || category!="" || query!="") {
                    view.Children.Add(Empty("Search","没有匹配的记录","换个关键词，或清除当前筛选。",Go("清除筛选",()=>ShowPage(page),"outline")));
                } else if(page=="pending") EmptyInbox();
                else if(page=="archived") view.Children.Add(Empty("Archive","归档为空","忽略的建议与归档的记录可以在这里找回。"));
                else {
                    string help=page=="judgment"?"个人资料、性格和感悟只供自己查看。审美和偏好可按场景使用。":
                        page=="memory"?"在这里收集笔记、文献和事实。可以从 Markdown 或纯文本文件导入。":
                        "记下可重复使用的方法，也可以导入 SKILL.md 和指定的参考文件。";
                    view.Children.Add(Empty(page=="judgment"?"Notebook":page=="skill"?"PenTool":"LibraryBig",
                        "还没有"+Kind(page)+"记录",help,Go("新建记录",()=>Edit(null,page),"main","Plus")));
                }
                return;
            }
            var rows=result.Rows("items");
            if(recordRows.Count+rows.Length>PageSize*4)recordRows.Clear();
            foreach(var item in rows) {
                string key=item.S("id")+"/"+item.N("revision");
                UIElement control;
                if(!recordRows.TryGetValue(key,out control)) {
                    control=RecordRow(item);
                    recordRows.Add(key,control);
                }
                view.Children.Add(control);
                view.Children.Add(Line(0,0));
            }
            if(offset>0 || result.N("count")>rows.Length) {
                var prev=Go("上一页",async ()=>{offset=Math.Max(0,offset-PageSize);await LoadRows(false);scroll.ScrollToTop();},"outline");
                var next=Go("下一页",async ()=>{offset+=PageSize;await LoadRows(false);scroll.ScrollToTop();},"outline");
                prev.IsEnabled=offset>0;next.IsEnabled=offset+rows.Length<result.N("count");
                view.Children.Add(Space(Apart(Hint((offset+1)+" – "+(offset+rows.Length)+" / "+result.N("count")),Row(prev,Space(next,0,0,0,10))),16));
            }
        }

        FrameworkElement Empty(string icon,string title,string note,FrameworkElement action=null) {
            var text=Txt(note,14,"fade"); text.MaxWidth=445;text.TextAlignment=TextAlignment.Center;text.HorizontalAlignment=HorizontalAlignment.Center;
            var body=Col(Space(IconOf(icon,49,"pine"),0,0,17),Heading(title,23),Space(text,8,0,22),action);
            foreach(FrameworkElement el in body.Children) el.HorizontalAlignment=HorizontalAlignment.Center;
            return Space(body,Height<640?46:Math.Max(82,(Height-466)*0.48));
        }
        void EmptyInbox() {
            var writers=state.Rows("links").Where(x=>x.Yes("canPropose")).ToArray();
            bool linked=writers.Length>0;
            bool connected=writers.Any(x=>x.N("lastSeen")>0 || x.N("lastHook")>0);
            bool needsHooks=writers.Any(x=>x.S("client")=="codex" && !x.Yes("localSession") && x.Yes("installed") && x.Yes("discovery") && x.N("lastHook")==0);
            var actions=Row();
            if(!linked)actions.Children.Add(Go("连接 Agent",()=>ShowPage("links"),"main","Plug"));
            else if(!connected)actions.Children.Add(Go("查看连接",()=>ShowPage("links"),"main","Plug"));
            actions.Children.Add(Space(Btn("预览提醒",PreviewAlert,connected?"main":"outline","Bell"),0,0,0,connected?0:10));
            var lead=connected?"暂无待确认的建议":linked?"等待 Agent 接入":"接入常用的 Agent";
            var note=connected?"新建议会留在这里。关闭主窗口后，可可龙仍在托盘中运行。":
                linked?"重启客户端后，连接状态会自动更新。":
                "接入 Agent 后，新的建议会在这里等你确认。\n你也可以随时记下自己的想法。";
            if(needsHooks)note+=state.M("recent").Yes("available")?"\n点「上一条」可直接开启本机读取。":"\n在终端运行 codex，再输入 /hooks，审核输入与结束事件。";
            if(!connected && state.M("recent").Yes("enabled"))note="本机读取已开启，等待 Codex 的新消息。";
            if(state.M("recent").Yes("offline")){
                lead="暂时读不到 Codex";note="请检查本机会话目录。其他接入不受影响。";
                actions=Row(Go("查看连接",()=>ShowPage("links"),"main","Plug"));
            }else if(connected){
                bool showRecent=state.M("recent").Yes("enabled") || state.M("recent").Yes("other");
                note=showRecent?"需要核对刚才的消息时，点「上一条」查看处理结果。":"收到新建议时，会在这里等你确认。";
                actions=Row();
            }
            if(Paused){
                lead="采集和发送已暂停";note="恢复后只处理新消息，暂停期间的对话不会补读。";
                actions=Row(Go("恢复采集和发送",ToggleCapture,"main","Bell"));
            }
            var center=Empty(linked&&!connected?"Plug":"Inbox",lead,note,actions);
            view.Children.Add(center);
            view.Children.Add(Line(Height<640?39:Math.Max(76,(Height-454)*0.46),19));
            var text=Txt(Paused?"不自动处理新消息，仍可手动编辑。":"关闭窗口后仍在托盘运行。"+
                (Settings.Yes("fullPreview")?"提醒会显示完整正文，包括个人资料。":Settings.Yes("showText")?"提醒仅预览简短内容，个人资料保持隐藏。":"提醒已隐藏正文。"),13,"fade");
            var prompt=Apart(Col(One("后台提醒",14,"ink",true),Space(text,5)),Btn("提醒设置",async ()=>await Guard(()=>ShowPage("settings")),"plain","Settings2"));
            view.Children.Add(prompt);
        }
        UIElement RecordRow(Map item) {
            string kind=item.S("kind"), status=item.S("status"), id=item.S("id");
            bool pending=status=="pending";
            string type=Subtype(kind,item.S("subtype"));
            string more=item.Join("scenes");
            if(item.S("group")!="")more=more!="" ? more+"  ·  "+item.S("group"):item.S("group");
            string meta=type+(more==""?"":"  ·  "+more);
            if(item.S("targetId")!="")meta="修订  /  "+meta;
            var date=One(item.Time("updatedAt"),12,"fade");
            var top=Apart(One(meta,13,pending?"warm":"pine",true),date);
            var title=One(item.S("title"),19,"ink",true);title.FontFamily=Font("book");
            string sample=item.S("preview");
            if(kind=="skill" || kind=="memory"){
                var md=sample.TrimStart('\uFEFF').Replace("\r\n","\n");
                if(md.StartsWith("---\n")){
                    int end=md.IndexOf("\n---\n",StringComparison.Ordinal);
                    sample=end<0?"":md.Substring(end+5).Trim();
                }
            }
            var body=One(Flat(sample,136),14,"fade");
            var desc=Col(top,Space(title,5));
            string mainTitle=Flat(item.S("title"),136),preview=Flat(sample,136);
            if(preview!="" && mainTitle!=preview && !(mainTitle.EndsWith("…") && preview.StartsWith(mainTitle.TrimEnd('…')) && preview.Length<38))desc.Children.Add(Space(body,4));
            var hit=Go("打开记录",()=>OpenRecord(id),"plain");
            hit.Content=desc;hit.Padding=new Thickness(7,5,7,4);
            hit.HorizontalContentAlignment=HorizontalAlignment.Stretch;
            Id(hit,"record-"+id,item.S("title"));
            var controls=Row();
            if(pending) {
                controls.Children.Add(Go("忽略",()=>Decision(item,"reject"),"muted"));
                bool canOrganize=item.Yes("organize") && background==null && model!=null && model.Since>0 && item.N("updatedAt")>model.Since;
                controls.Children.Add(Space(Go(canOrganize?"整理并查看":"查看建议",()=>canOrganize?OrganizeAndOpen(item):OpenRecord(id),"main","ChevronRight"),0,0,0,6));
            }else if(status=="archived") {
                controls.Children.Add(Go("永久删除",()=>Decision(item,"delete"),"muted"));
                controls.Children.Add(Go("恢复",()=>Decision(item,"restore"),"outline","RotateCcw"));
            }else {
                controls.Children.Add(Go("归档",()=>Decision(item,"archive"),"muted","Archive"));
                controls.Children.Add(Go("编辑",()=>OpenRecord(id),"outline","Pencil"));
            }
            var scope=pending?"待确认":Scope(item.S("scope"));
            var source=state.A("personalTypes").Contains(item.S("subtype"))?item.S("source"):ProjectName(item.S("projectId"))+"  ·  "+item.S("source");
            if(item.N("fileCount")>0) source+="  ·  "+item.N("fileCount")+" 个附件";
            string mark=pending?"Inbox":item.S("scope")=="private"?"LockKeyhole":"Folder";
            var info=new DockPanel();
            if(!pending) {
                var badge=Box(Row(Space(IconOf(mark,14),0,6),One(scope,12,"fade")),"soft",4,5);
                badge.VerticalAlignment=VerticalAlignment.Center;
                info.Children.Add(Space(badge,0,10,0,7));
            }
            info.Children.Add(Space(One(source,12.5,"fade"),0,9,0,pending?7:0));
            var captions=Apart(info,controls);
            return Space(Col(hit,Space(captions,4,6)),14,0,15);
        }
        async Task OpenRecord(string id) {
            await StopRouteForReview(id);
            var detail=await db.Call("open",new{id});
            await Edit(detail,null);
        }
        async Task Decision(Map row,string action) {
            if(action=="reject" && row.S("id")==routingId) {
                await StopRouteForReview(row.S("id"));
                var current=await db.Call("detail",new{id=row.S("id")});
                if(current.S("status")=="pending" && current.Yes("modelAssisted") &&
                    current.N("revision")==row.N("revision")+1)row=current;
            }
            if(action=="delete" && !Confirm(this,"将永久删除「"+Flat(row.S("title"),65)+"」和它的历史版本。此操作无法撤销。","永久删除"))return;
            if(action=="restore" && row.S("scope")!="private" &&
                !Confirm(this,"恢复后，这条已确认的资料将再次按原范围供 Agent 使用。","恢复记录"))return;
            var after=await db.Call("decide",new{id=row.S("id"),revision=row.N("revision"),action,confirm=action=="delete"});
            await Reload(true);
            if(action=="delete"){Say("记录已永久删除");return;}
            if(action=="undo"){Say("已撤销上一次更改");return;}
            string label=action=="archive"?"已归档":action=="reject"?"已忽略，可从归档找回":"已恢复";
            Say(label,"撤销",()=>Decision(after,"undo"));
        }
    }
}
