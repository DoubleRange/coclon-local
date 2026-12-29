using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Input;
using System.Windows.Threading;
using Map=System.Collections.Generic.Dictionary<string,object>;

namespace Coclon {
    sealed partial class Shell {
        static FrameworkElement Fold(string label,UIElement child,bool expanded=false,string icon="ChevronDown") {
            var toggle=Tiny(label,null,icon);
            toggle.Foreground=B("pine");
            child.Visibility=expanded?Visibility.Visible:Visibility.Collapsed;
            toggle.Click+=delegate{child.Visibility=child.Visibility==Visibility.Visible?Visibility.Collapsed:Visibility.Visible;};
            return Space(Col(AtLeft(toggle),child),9);
        }
        static TextBox ReadOnly(string text,int height=125) {
            var t=Input(text,"",0,true);t.IsReadOnly=true;t.Height=height;t.Background=B("soft");
            return t;
        }
        static FrameworkElement Attachments(Map[] files,Window parent) {
            var list=Col();
            foreach(var file in files) {
                var b=Btn(Flat(file.S("path"),29),delegate{
                    var win=new Sheet(parent,"参考文件",640,536);
                    win.Add(Txt(file.S("path"),14,"ink",true),Space(ReadOnly(file.S("content"),282),12),
                        Space(Hint("只提供文本预览，文件不会在这里运行。"),8));
                    win.Cancel("关闭");win.ShowDialog();
                },"outline","FileText");
                b.ToolTip=file.S("path");
                Id(b,"open-attachment-"+list.Children.Count,file.S("path"));
                list.Children.Add(Space(AtLeft(b),5));
            }
            return Fold("参考文件（"+files.Length+"）",list,false,"Paperclip");
        }
        bool KnownScene(string name){
            return state.A("scenes").Any(s=>String.Equals(s.ToString().Normalize(System.Text.NormalizationForm.FormKC).Trim(),name.Normalize(System.Text.NormalizationForm.FormKC).Trim(),StringComparison.OrdinalIgnoreCase));
        }
        FrameworkElement SceneField(TextBox input,string label) {
            var pick=Tiny("选择",null,"ChevronDown","accent");
            pick.IsEnabled=state.A("scenes").Length>0;
            var menu=new ContextMenu{MaxHeight=312,Background=B("paper")};
            pick.Click+=delegate{
                menu.Items.Clear();
                foreach(var item in state.A("scenes")) {
                    string name=item.ToString();
                    var option=new MenuItem{Header=name,IsCheckable=true,IsChecked=Tags(input.Text).Contains(name,StringComparer.OrdinalIgnoreCase)};
                    option.Click+=delegate{
                        var selected=Tags(input.Text).Where(a=>!a.Equals(name,StringComparison.OrdinalIgnoreCase)).ToList();
                        if(option.IsChecked) selected.Add(name);
                        input.Text=String.Join("、",selected);
                    };
                    menu.Items.Add(option);
                }
                menu.PlacementTarget=pick;
                menu.Placement=System.Windows.Controls.Primitives.PlacementMode.Bottom;
                menu.IsOpen=true;
            };
            pick.MinHeight=36;
            return Field(label,Apart(input,Space(pick,0,0,0,6)));
        }
        async Task<FrameworkElement> Differences(Map old,Map newer) {
            var stack=Col();
            var parts=new List<string>();
            if(old.S("title")!=newer.S("title"))parts.Add("原题名  "+old.S("title"));
            if(old.S("subtype")!=newer.S("subtype"))parts.Add("原类别  "+Subtype(old.S("kind"),old.S("subtype")));
            if(old.Join("scenes")!=newer.Join("scenes"))parts.Add("原场景  "+(old.Join("scenes")==""?"未设置":old.Join("scenes")));
            foreach(var x in new[]{new Choice("when","适用条件"),new Choice("except","例外"),new Choice("group","分组")}) {
                if(old.S(x.Key)!=newer.S(x.Key))parts.Add("原"+x.Name+"  "+(old.S(x.Key)==""?"未设置":old.S(x.Key)));
            }
            var prior=old.Rows("files").ToDictionary(f=>f.S("path"),f=>f.S("content"));
            var next=newer.Rows("files").ToDictionary(f=>f.S("path"),f=>f.S("content"));
            foreach(var key in prior.Keys.Union(next.Keys)) {
                if(!prior.ContainsKey(key))parts.Add("新增文件  "+key);
                else if(!next.ContainsKey(key))parts.Add("移除文件  "+key);
                else if(prior[key]!=next[key])parts.Add("更新文件  "+key);
            }
            if(parts.Count>0)stack.Children.Add(Space(Txt(String.Join("\n",parts),13,"warm"),0,0,8));
            if(old.S("body")!=newer.S("body")) {
                if(old.S("body").Length+newer.S("body").Length>16000) {
                    stack.Children.Add(Txt("原内容",13,"fade",true));
                    stack.Children.Add(ReadOnly(old.S("body")));
                } else {
                    var diff=await db.Call("compare",new{before=old.S("body"),after=newer.S("body")});
                    var doc=Txt("",14);
                    foreach(var part in diff.Rows("result")) {
                        var run=new Run(part.S("value"));
                        if(part.Yes("added")){run.Foreground=B("pine");run.Background=B("leaf");}
                        else if(part.Yes("removed")){run.Foreground=B("warm");run.Background=B("warmSoft");run.TextDecorations=TextDecorations.Strikethrough;}
                        doc.Inlines.Add(run);
                    }
                    var panel=Scroll(doc);panel.MaxHeight=156;
                    stack.Children.Add(panel);
                }
            } else stack.Children.Add(Hint("正文未变化。"));
            return Space(Box(Col(Space(Txt("与原记录对比",13,"ink",true),0,0,5),stack),"soft",13),11);
        }
        void Materials(Window owner,Map row) {
            var sheet=new Sheet(owner,"原始材料",588,556);
            sheet.Add(Heading("原始材料"),Space(Hint("按保存时间从新到旧排列，仅供本人核对。"),5));
            foreach(var entry in row.Rows("sources").Reverse()){
                var label=One(entry.S("source")+"  ·  "+entry.Time("at"),13,"pine",true);
                label.ToolTip=entry.S("source");
                sheet.Add(Space(label,18),Space(ReadOnly(entry.S("text"),entry.S("text").Length>160?164:78),6));
            }
            sheet.Cancel("关闭");sheet.ShowDialog();
        }
        async Task History(Window owner,Map row) {
            var sheet=new Sheet(owner,"版本记录",605,580);
            sheet.Add(Heading("版本记录"),Space(Hint("当前为第 "+row.N("revision")+" 版。打开旧版本可以查看与复制。"),6),Line(16,1));
            var list=Col();
            long before=row.N("revision");
            Button more=null;
            Func<Task> load=async ()=>{
                var result=await db.Call("history",new{id=row.S("id"),revision=row.N("revision"),before});
                var items=result.Rows("result");
                foreach(var item in items) {
                    var preview=Go("查看",async ()=>{
                        var v=await db.Call("version",new{id=row.S("id"),revision=item.N("revision")});
                        var detail=new Sheet(sheet,"历史版本",610,578);
                        detail.Add(Heading(v.S("title"),19),
                            Hint("第 "+v.N("revision")+" 版  ·  "+v.Time("updatedAt")+"  ·  "+v.S("source")),
                            Space(Txt(Subtype(v.S("kind"),v.S("subtype"))+"  ·  "+Scope(v.S("scope"))+"  "+v.Join("scenes"),14,"pine"),14),
                            Space(ReadOnly(v.S("body"),210),10));
                        foreach(var f in new[]{new Choice("group","分组"),new Choice("when","适用条件"),new Choice("except","例外"),new Choice("evidence","本人依据")}) {
                            if(v.S(f.Key)!="")detail.Add(Space(Hint(f.Name+"   "+v.S(f.Key)),9));
                        }
                        if(v.Rows("files").Length!=0)detail.Add(Attachments(v.Rows("files"),detail));
                        detail.Cancel("关闭");detail.ShowDialog();
                    },"outline","Eye");
                    list.Children.Add(Space(Apart(Col(One(item.S("title"),15,"ink",true),
                        One("第 "+item.N("revision")+" 版  ·  "+item.Time("updatedAt")+"  ·  "+Status(item.S("status"))+"  ·  "+Scope(item.S("scope")),12,"fade")),preview),12,0,12));
                    list.Children.Add(Line(0,0));before=item.N("revision");
                }
                more.Visibility=items.Length==60?Visibility.Visible:Visibility.Collapsed;
            };
            more=Go("更早版本",load,"plain");
            sheet.Add(list,Space(more,12));sheet.Cancel("关闭");
            await load();sheet.ShowDialog();
        }
        async Task Edit(Map row,string preset) {
            bool fresh=row.S("id")=="", pending=row.S("status")=="pending", archived=row.S("status")=="archived";
            bool draft=fresh && row==null, stale=row.Yes("stale");
            var files=row.Rows("files");
            bool targeted=row.S("targetId")!="";
            bool routing=pending && row.Yes("autoProject") && !targeted;
            bool concise=routing && row.Yes("titleDerived") && row.S("title").Trim()==row.S("body").Trim();
            var target=row.M("before");
            bool revision=target!=null && row.Yes("ruleRevision");
            bool document=revision && row.Yes("documentRevision");
            bool supplement=revision && !document && row.S("body")!=row.S("evidence");
            string title=pending?(targeted?"确认修改":"确认建议"):archived?"已归档":fresh?(draft?"记一笔":"导入资料"):"编辑记录";
            if(row.Yes("fromRecent"))title="核对内容";
            double compactHeight=(targeted?634:draft?518:files.Length>0?559:516)+(routing?52:0)-(concise?42:0);
            if(row.Yes("modelAssisted") && !concise)compactHeight-=32;
            if(revision)compactHeight=supplement?713:640;
            if(document)compactHeight=675;
            if(row.S("original")!="")compactHeight+=38;
            var sheet=new Sheet(this,title,596,compactHeight);
            sheet.MinWidth=Math.Min(518,sheet.Width);
            var heading=Heading(title,25);
            var tools=Row();
            Map imported=null;
            if(draft) {
                var fileButton=Go("选择文件",async()=>{
                    var value=await ChooseMaterial(sheet);
                    if(value==null)return;
                    imported=value;
                    sheet.Done();
                },"outline","Paperclip");
                fileButton.ToolTip="选择 TXT、Markdown、SKILL.md 或 DOCX 正文";
                Id(fileButton,"choose-file");
                tools.Children.Add(fileButton);
            }
            if(!pending && row.Rows("sources").Length>0){
                var sourceButton=Tiny("原始材料 "+row.Rows("sources").Length,()=>Materials(sheet,row),"BookOpen");
                Id(sourceButton,"document-sources","原始材料");
                tools.Children.Add(sourceButton);
            }
            if(row.N("revision")>1)tools.Children.Add(Go("版本记录",()=>History(sheet,row),"muted","History"));
            long proofCount=row.N("evidenceCount");
            if(pending && !document && row.S("evidence")!="")tools.Children.Add(Tiny(proofCount>0?"查看 "+proofCount+" 条依据":"查看依据",()=>{
                var source=new Sheet(sheet,"查看依据",542,445);
                source.Add(Heading(proofCount>0?"识别依据":"查看依据"),Space(Hint("仅供本人核对，不会随记录交给 Agent。"),6),Space(ReadOnly(row.S("evidence"),209),15));
                source.Cancel("关闭");source.ShowDialog();
            },"BookOpen"));
            if(row.S("original")!="")tools.Children.Add(Tiny("对照原文",()=>{
                var win=new Sheet(sheet,"对照原文",555,405);
                win.Add(Heading(row.Yes("fromReply")?"Agent 回复":"我发的"),Space(ReadOnly(row.S("original"),216),14));
                win.Cancel("关闭");win.ShowDialog();
            },"BookOpen"));
            if(fresh)sheet.Add(Apart(heading,tools));
            else {
                string origin=proofCount>0?"多轮识别":(pending?"来自 ":"")+row.S("source");
                var meta=One(origin+(routing || state.A("personalTypes").Contains(row.S("subtype"))?"":"  ·  "+ProjectName(row.S("projectId")))+(targeted?"  ·  修订":archived?"  ·  已归档":""),13.5,"fade");
                meta.ToolTip=row.Time("updatedAt");
                if(pending && row.Yes("modelAssisted"))meta.Text+=document||row.Yes("organizedDraft")?"  ·  模型整理":"  ·  模型辅助分类";
                sheet.Add(Apart(Apart(meta,new Border{Width=6}),tools));
            }
            if(row.Yes("isWord"))sheet.Add(Space(Hint("只提取了文档正文，请在保存前核对内容。"),7));
            if(stale)sheet.Add(Space(Box(Txt("原记录已经有变化，当前建议无法直接覆盖。可先复制需要保留的内容，再忽略这条建议。",13,"warm"),"warmSoft",12),12));
            if(target!=null && !revision)sheet.Add(await Differences(target,row));
            string k=row.S("kind")!="" ? row.S("kind"):preset??"memory";
            string initial=row.S("subtype");
            if(initial=="")initial=k=="skill"?"method":k=="judgment"?"insight":"note";
            var choices=Kinds.Where(type=>!(targeted||files.Length>0)||type==k)
                .SelectMany(type=>state.M("subtypes").M(type).Select(entry=>new Choice(type+"/"+entry.Key,Kind(type)+"  ·  "+entry.Value))).ToArray();
            var typeBox=Select(choices,k+"/"+initial);
            var body=Input(row.S("body"),draft?"写下想留下的内容，或粘贴一段资料…":"填写正文",2097152,true);
            body.Height=draft?234:row.Yes("modelAssisted")?132:164;body.FontSize=16;TextBlock.SetLineHeight(body,28);
            if(draft)body.Padding=new Thickness(14,12,14,12);
            var name=Input(row.S("title"),"标题，可留空自动生成",300);
            name.ToolTipOpening+=delegate{name.ToolTip=name.Text;};
            name.ToolTip=name.Text;
            var places=Projects().ToList();
            string choice=fresh?(project==""||project==IdentityFilter?DefaultProject:project):row.S("projectId");
            if(routing && row.S("suggestedProject")!="") {
                places.Insert(0,new Choice("@new","新建 · "+row.S("suggestedProject")));
                choice="@new";
            }
            var folder=Select(places,choice);
            var context=Input(row.Join("scenes"),"输入或选择场景",860);
            var sceneBox=SceneField(context,"适用场景");
            string initialScope=target!=null?target.S("scope"):row.S("scope");
            var readLinks=state.Rows("links").Where(l=>l.Yes("canRead")).ToArray();
            var eligibleReaders=readLinks.Where(l=>l.Yes("automatic")).ToArray();
            var additions=new Dictionary<string,CheckBox>();
            bool autoReaders=readLinks.Any(l=>l.Yes("automatic")) || initialScope=="agents";
            var scopes=new List<string>{"private"};
            if(autoReaders && routing)scopes.Add("agents");
            if(!autoReaders || initialScope=="project" || readLinks.Any(l=>!l.Yes("automatic")))scopes.Add("project");
            scopes.Add("scene");
            if(autoReaders && !routing)scopes.Add("agents");
            var access=Select(scopes.Select(s=>new Choice(s,Scope(s))),initialScope);
            var hint=Hint("");
            var group=Input(row.S("group"),"例如，参考文献、作品集",200);
            var when=Input(row.S("when"),"适合哪些任务",16000,true);when.Height=72;
            var except=Input(row.S("except"),"命中任一词就跳过，用逗号分开",16000,true);except.Height=72;
            var evidence=Input(row.S("evidence"),"仅供自己查看，不会通过连接提供给 Agent",64000,true);evidence.Height=88;
            if(pending)evidence.IsReadOnly=true;
            CheckBox saveOriginal=null;
            Id(typeBox,"edit-type","保存位置与类型");
            Id(context,"edit-scenes","适用场景"); Id(access,"edit-access","可见范围");
            Id(body,"edit-body","正文");Id(name,"edit-name","标题");Id(folder,"edit-project","所属项目");
            if(document) {
                name.FontSize=21;name.FontFamily=Font("book");name.FontWeight=FontWeights.Bold;
                name.BorderThickness=new Thickness(0);name.Padding=new Thickness(0,5,0,5);
                var quote=ReadOnly(row.S("evidence"),66);
                Id(quote,"revision-quote","这次的原话");
                body.Height=158;
                sheet.Add(Space(name,10),Space(Txt("这次的原话",14,"ink",true),10),Space(quote,5),
                    Space(Apart(Txt("更新后的文档",14,"pine",true),Hint("可编辑，确认后可撤销")),12),Space(body,5),
                    Fold("与当前版本对照",await Differences(target,row)));
            }
            else if(revision) {
                name.FontSize=21;name.FontFamily=Font("book");name.FontWeight=FontWeights.Bold;
                name.BorderThickness=new Thickness(0);name.Padding=new Thickness(0,5,0,5);
                string previous=row.S("previousQuote");
                var oldText=ReadOnly(previous!=""?previous:target.S("body"),74);
                Id(oldText,"revision-before","之前的内容");
                sheet.Add(Space(name,10),Space(Apart(Txt(previous!=""?"之前的原话":"当前内容",14,"ink",true),Hint("确认后可撤销")),8),
                    Space(oldText,5));
                if(previous!="" && previous!=target.S("body"))
                    sheet.Add(Fold("查看当前生效的内容",ReadOnly(target.S("body"),92)));
                if(supplement) {
                    var quote=ReadOnly(row.S("evidence"),62);
                    Id(quote,"revision-quote","这次的原话");
                    sheet.Add(Space(Txt("这次的原话",14,"ink",true),10),Space(quote,5));
                }
                body.Height=105;
                var caption=Txt(supplement?"补充后的内容 · 可编辑":"这次的原话 · 可编辑",14,"pine",true);
                if(!supplement)body.TextChanged+=delegate{caption.Text=body.Text==row.S("body")?"这次的原话 · 可编辑":"修改后的内容";};
                sheet.Add(Space(caption,10),Space(body,5));
            }
            else if(draft)sheet.Add(Space(body,16));
            else if(concise) {
                body.Height=122;body.BorderThickness=new Thickness(0);
                body.Padding=new Thickness(2,6,2,6);
                sheet.Add(Space(Heading("要记住这条建议吗？",23),15),Space(body,5));
            }
            else {
                name.FontSize=23;name.FontFamily=Font("book");name.FontWeight=FontWeights.Bold;
                name.BorderThickness=body.BorderThickness=new Thickness(0);
                name.Padding=body.Padding=new Thickness(2,6,2,6);
                sheet.Add(Space(name,15),Space(body,5));
            }
            string originalBody=body.Text, originalWhen=when.Text, originalExcept=except.Text,originalEvidence=evidence.Text;
            if(row.Yes("fromRecent") && row.S("original")!=""){
                saveOriginal=new CheckBox{Content="同时保留原文，仅自己可见",IsChecked=false};
                Id(saveOriginal,"save-original","同时保留原文，仅自己可见");
                sheet.Add(Space(saveOriginal,8));
            }
            if(files.Length!=0)sheet.Add(Attachments(files,sheet));
            var summary=One("",14,"pine");summary.MaxWidth=250;
            var adjust=Tiny("",null);adjust.Content=Row(Space(IconOf("Bookmark",16,"pine"),0,7),summary,Space(IconOf("Pencil",14),0,0,0,9));
            Id(adjust,"edit-details","调整类别和场景");
            access.Width=autoReaders?148:131;access.Background=B("leaf");access.Foreground=B("pine");
            var lockIcon=IconOf("LockKeyhole",15,"pine");
            var scopeBox=Row(Space(lockIcon,0,6),access);
            FrameworkElement routeControl=null;
            if(routing) {
                folder.Width=213;folder.Foreground=B("pine");
                string reason=row.S("projectReason");
                var summaryText=reason=="folder"?"按目录匹配":reason=="text"?"按正文匹配":reason=="model"?"模型建议":
                    reason=="scene"?"按场景匹配":reason=="suggestion"?"确认后新建":"待归类，可调整";
                var reasonText=Hint(summaryText);
                folder.SelectionChanged+=delegate{reasonText.Text=KeyOf(folder)=="@new"?"确认后新建":"已选择项目";};
                routeControl=Space(AtLeft(Row(Space(IconOf("Folder",16,"pine"),0,9),folder,Space(reasonText,0,0,0,10))),10);
                sheet.Add(routeControl);
            }
            var placeLabel=One("",14,"pine",true);
            placeLabel.MaxWidth=364;placeLabel.HorizontalAlignment=HorizontalAlignment.Left;
            Id(placeLabel,"scene-proposal","场景建议");
            var clearTag=Tiny("不加场景",()=>{context.Text="";});
            Id(clearTag,"scene-clear","不加场景");
            clearTag.IsEnabled=!archived && !stale;
            var placement=Apart(placeLabel,clearTag);
            sheet.Add(Space(Apart(AtLeft(adjust),scopeBox),routing?7:15),Space(placement,5),Space(hint,6));
            if(initialScope=="agents" && row.S("status")=="active") {
                foreach(var reader in eligibleReaders.Where(l=>!row.A("readers").Contains(l.S("id")))) {
                    string readerName=reader.S("name");
                    if(eligibleReaders.Count(l=>l.S("name")==readerName)>1)readerName+=" · "+reader.S("id").Substring(0,8);
                    var option=new CheckBox{Content=Txt("同时共享给 "+readerName,13),IsChecked=false};
                    Id(option,"add-reader-"+reader.S("id"),"同时共享给 "+readerName);
                    additions.Add(reader.S("id"),option);
                    sheet.Add(Space(option,6));
                }
            }
            if(!fresh && !routing)folder.IsEnabled=false;
            var container=routing?new Border():Field("所属项目",folder);
            var conditions=Pair(Field("适用条件",when),Field("例外关键词",except),1.15,1);
            var typeField=Field("类别",typeBox);
            var groupField=Field("分组",group);
            var advance=Col(Line(9,0),draft||concise?Field("标题",name):null,Pair(typeField,sceneBox,1.15,1),
                Pair(container,groupField,1.15,1),conditions);
            if(!pending)advance.Children.Add(Field("私人备注",evidence));
            if(row.S("status")=="active"){
                var export=Tiny("导出 Markdown",()=>ExportDocument(sheet,row),"FileText");
                Id(export,"export-document","导出 Markdown");
                export.ToolTip="导出已保存的正文和适用条件，不附原始材料、私人备注或未保存的修改。";
                advance.Children.Add(Space(AtLeft(export),10));
            }
            advance.Visibility=Visibility.Collapsed;
            Id(advance,"detail-fields");sheet.Add(advance);
            Action expand=()=>{
                bool open=advance.Visibility!=Visibility.Visible;
                advance.Visibility=open?Visibility.Visible:Visibility.Collapsed;
                sheet.Height=Math.Min(open?723:compactHeight,SystemParameters.WorkArea.Height-30);
                if(open && sheet.IsVisible)sheet.Top=Math.Max(SystemParameters.WorkArea.Top+8,Math.Min(sheet.Top,SystemParameters.WorkArea.Bottom-sheet.Height-8));
                if(open)sheet.Dispatcher.BeginInvoke(new Action(()=>typeBox.BringIntoView()),DispatcherPriority.Loaded);
                else sheet.Viewer.ScrollToHome();
            };
            adjust.Click+=delegate{expand();};
            if(draft)sheet.Leading.Children.Add(Tiny("更多选项",expand));
            if(archived || stale) {
                foreach(var text in new[]{name,body,context,group,when,except,evidence}) text.IsReadOnly=true;
                typeBox.IsEnabled=access.IsEnabled=sceneBox.IsEnabled=false;
            }
            bool dirty=false, automated=false, setType=!draft||preset!=null, setScene=!draft;
            foreach(var option in additions.Values)option.Click+=delegate{dirty=true;};
            if(saveOriginal!=null)saveOriginal.Click+=delegate{dirty=true;};
            bool followBody=row.Yes("titleDerived");
            string derivedFrom=body.Text;
            name.TextChanged+=delegate{if(!automated)followBody=false;};
            var debounce=new DispatcherTimer{Interval=TimeSpan.FromMilliseconds(320)};
            Func<string> subtype=()=>KeyOf(typeBox).Split('/')[1];
            Func<bool> personal=()=>state.A("personalTypes").Contains(subtype());
            Func<string> scope=()=>personal()?"private":KeyOf(access);
            Action explain=()=>{
                string categoryName=Subtype(KeyOf(typeBox).Split('/')[0],subtype());
                var tags=Tags(context.Text);
                placement.Visibility=personal()||tags.Length==0?Visibility.Collapsed:Visibility.Visible;
                var labels=tags.Select(s=>(KnownScene(s)?"沿用 · ":"新建 · ")+s).ToArray();
                string label=String.Join("　",labels);
                placeLabel.Text=label;placeLabel.ToolTip=label+"（确认保存后生效）";
                summary.Text=(draft && preset==null && body.Text=="" && !setType)?"调整类别和场景":categoryName+(personal()?"":"  ·  调整场景");
                if(!personal() && (when.Text.Trim()!="" || except.Text.Trim()!=""))summary.Text+="  ·  有条件";
                adjust.ToolTip=summary.Text+"  ·  点击调整";
                lockIcon.Visibility=scope()=="private"?Visibility.Visible:Visibility.Collapsed;
                foreach(var option in additions.Values){
                    option.Visibility=scope()=="agents"?Visibility.Visible:Visibility.Collapsed;
                    if(scope()!="agents")option.IsChecked=false;
                }
                hint.Visibility=scope()=="private" && !personal() && !targeted?Visibility.Collapsed:Visibility.Visible;
                if(personal())hint.Text="个人资料、性格、经历、价值观与感悟只供本人查看。";
                else if(scope()=="private")hint.Text="仅保存在本机，已连接的 Agent 也无法读取这条记录。";
                else {
                    var currentScenes=Tags(context.Text);
                    var prior=target??row;
                    var matches=readLinks.Where(l=>scope()=="agents"?l.Yes("automatic") && (prior.S("scope")!="agents" || prior.A("readers").Contains(l.S("id"))):
                        scope()=="project"?l.S("projectId")==KeyOf(folder):l.A("scenes").Any(s=>currentScenes.Contains((string)s,StringComparer.OrdinalIgnoreCase))).Select(l=>l.S("name")).ToArray();
                    string names=matches.Length>0?"可读  "+String.Join("、",matches.Distinct().Take(3).Select(s=>Flat(s,14)))+(matches.Length>matches.Distinct().Take(3).Count()?" 等 "+matches.Length+" 个连接":""):"目前没有可读连接。";
                    hint.Text=scope()=="agents" && matches.Length>0?"可读  "+String.Join("、",matches):
                        (scope()=="agents"?"":scope()=="project"?"本项目":"跨项目场景")+names;
                    hint.ToolTip=scope()=="agents"?"仅共享给本次列出的连接。新接入的 Agent 不会继承权限。\n"+String.Join("、",matches):
                        scope()=="project"?"授权读取该项目的 Agent 可使用。":"获准使用其中任一场景的 Agent 均可跨项目使用。";
                }
            };
            Action refreshType=()=>{
                bool locked=personal();
                if(locked || (subtype()=="decision" && scope()=="scene"))access.SelectedIndex=0;
                var cross=access.ItemContainerGenerator.ContainerFromIndex(scopes.IndexOf("scene")) as ComboBoxItem;
                if(cross!=null)cross.IsEnabled=subtype()!="decision";
                access.IsEnabled=!locked&&!archived&&!stale;
                sceneBox.IsEnabled=!locked&&!archived&&!stale;
                sceneBox.Visibility=locked?Visibility.Hidden:Visibility.Visible;
                container.Visibility=locked?Visibility.Hidden:Visibility.Visible;
                conditions.Visibility=locked?Visibility.Collapsed:Visibility.Visible;
                Grid.SetColumnSpan(typeField,locked?3:1);
                Grid.SetColumn(groupField,locked?0:2);
                Grid.SetColumnSpan(groupField,locked?3:1);
                if(routeControl!=null)routeControl.Visibility=locked?Visibility.Collapsed:Visibility.Visible;
                folder.IsEnabled=!locked && (fresh || routing);
                explain();
            };
            access.DropDownOpened+=delegate{
                var opt=access.ItemContainerGenerator.ContainerFromIndex(scopes.IndexOf("scene")) as ComboBoxItem;
                if(opt!=null) opt.IsEnabled=subtype()!="decision";
            };
            refreshType();
            typeBox.SelectionChanged+=delegate{
                if(!automated){dirty=true;setType=true;}
                refreshType();
            };
            access.SelectionChanged+=delegate{
                if(!automated)dirty=true;
                if(KeyOf(access)=="scene" && subtype()=="decision")access.SelectedIndex=0;
                explain();
            };
            folder.SelectionChanged+=delegate{dirty=true;explain();};
            context.TextChanged+=delegate{if(!automated){dirty=true;setScene=true;}explain();};
            when.TextChanged+=delegate{explain();};except.TextChanged+=delegate{explain();};
            Func<bool,Task> suggest=async final=>{
                string sample=body.Text;
                if(String.IsNullOrWhiteSpace(sample)){explain();return;}
                var suggested=await db.Call("classify",new{body=Excerpt(sample,2400)});
                if(body.Text!=sample || !sheet.IsVisible || (!final && sheet.Busy))return;
                automated=true;
                try {
                    if(!setType && (access.SelectedIndex==0 || state.A("personalTypes").Contains(suggested.S("subtype")))){
                        string key=suggested.S("kind")+"/"+suggested.S("subtype");
                        int pos=Array.FindIndex(choices,c=>c.Key==key);
                        if(pos>=0)typeBox.SelectedIndex=pos;
                    }
                    if(!setScene)context.Text=suggested.Join("scenes");
                    if(followBody && sample!=derivedFrom){name.Text=suggested.S("title");derivedFrom=sample;}
                    if(String.IsNullOrWhiteSpace(name.Text))name.Tag=suggested.S("title");
                    if(final && String.IsNullOrWhiteSpace(name.Text))name.Text=suggested.S("title");
                    refreshType();
                } finally {automated=false;}
            };
            debounce.Tick+=async delegate{debounce.Stop();try{await suggest(false);}catch(Exception e){sheet.Fail(Entry.FailText(e));}};
            foreach(var box in new[]{body,name,group,when,except,evidence}) {
                box.TextChanged+=delegate{if(!automated){dirty=true;sheet.Error.Visibility=Visibility.Collapsed;}};
            }
            body.TextChanged+=delegate{
                if(draft)tools.Children[0].IsEnabled=String.IsNullOrWhiteSpace(body.Text);
                if(draft || followBody){
                    debounce.Stop();debounce.Start();
                }
            };
            if(!archived && !stale && model!=null && !row.Yes("fromRecent") && (fresh || (pending && !row.Yes("modelAssisted") && !personal()))) {
                bool tagsOnly=!fresh || files.Length!=0 || row.S("subtype")=="package";
                var modelButton=Go(tagsOnly?"判断场景":"用模型识别",async()=>{
                    if(sheet.Busy)return;
                    string text=body.Text;
                    if(String.IsNullOrWhiteSpace(text)){sheet.Fail("请先输入内容。");return;}
                    var policy=await db.Call("modelAllowed",new{body=text});
                    if(!policy.Yes("allowed")){sheet.Fail("内容包含敏感信息、拒绝记录的表达或超过 16000 字，请使用本机识别。");return;}
                    var matches=await db.Call("sceneChoices",new{body=text});
                    if(!Confirm(sheet,"将当前正文发送给 "+model.Host+" 的 "+model.Model+"。"+Disclosure(matches)+"不发送附件、备注和其他记录。","判断类别与场景"))return;
                    sheet.Busy=true;sheet.Footer.IsEnabled=sheet.Leading.IsEnabled=false;
                    sheet.Body.IsEnabled=false;sheet.Error.Visibility=Visibility.Collapsed;
                    try {
                        var answer=await model.Tag(text,matches.A("names"),System.Threading.CancellationToken.None);
                        var proposed=await db.Call("modelResult",new{body=text,result=answer});
                        if(tagsOnly){
                            context.Text=proposed.Join("scenes");setScene=true;dirty=true;
                            if(context.Text=="")sheet.Fail("暂时没有合适的场景，可以直接保存或手动填写。");
                            refreshType();return;
                        }
                        int pos=Array.FindIndex(choices,c=>c.Key==proposed.S("kind")+"/"+proposed.S("subtype"));
                        if(pos<0)return;
                        typeBox.SelectedIndex=pos;setType=setScene=true;
                        context.Text=proposed.Join("scenes");name.Text=proposed.S("title");
                        followBody=true;derivedFrom=text;
                        access.SelectedIndex=0;refreshType();
                        if(context.Text=="" && !personal())sheet.Fail("暂时没有合适的场景，可手动调整。");
                        dirty=true;
                    } catch(Exception ex){sheet.Fail(Entry.FailText(ex)+" 已保留本机结果。");}
                    finally {sheet.Busy=false;sheet.Footer.IsEnabled=sheet.Leading.IsEnabled=sheet.Body.IsEnabled=true;}
                },"plain","Sparkles");
                Id(modelButton,"tag-with-model");
                tools.Children.Insert(draft?1:0,modelButton);
            }
            Map saved=null;
            string done="";
            sheet.Closed+=delegate{debounce.Stop();};
            sheet.Closing+=delegate(object sender,System.ComponentModel.CancelEventArgs e){
                if(!e.Cancel && !sheet.Committed && dirty && !Confirm(sheet,"尚有未保存的修改。确定放弃吗？","放弃修改"))e.Cancel=true;
            };
            if(row.M("undo")!=null && !archived) {
                var prior=row.M("undo");
                sheet.ActionButton("撤销上次修改",async()=>{
                    string what=prior.S("status")=="active"?Scope(prior.S("scope")):Status(prior.S("status"));
                    if(!Confirm(sheet,"将恢复到「"+Flat(prior.S("title"),60)+"」的上一版，状态为「"+what+"」。当前未保存的内容会丢失。","撤销上次修改"))return;
                    saved=await db.Call("decide",new{id=row.S("id"),revision=row.N("revision"),action="undo"});
                    done="undo";sheet.Done();
                },"muted","Undo2",true);
            }
            if(pending)sheet.ActionButton("忽略",async()=>{
                if(dirty && !Confirm(sheet,"将放弃本次编辑并把原建议移到归档。","忽略建议"))return;
                saved=await db.Call("decide",new{id=row.S("id"),revision=row.N("revision"),action="reject"});
                done="reject";sheet.Done();
            },"muted",null,true);
            if(row.Yes("documentRevision")) {
                var separate=sheet.ActionButton("原话另存",async()=>{
                    if(!Confirm(sheet,"只保存这次的原话，仅自己可见。现有文档不变，本次修订稿将放弃。","单独保存原话"))return;
                    saved=await db.Call("decide",new{id=row.S("id"),revision=row.N("revision"),action="approve",scope="private",separate=true});
                    done="separate";sheet.Done();
                },"muted",null,true);
                Id(separate,"document-separate","单独保存原话");
            }
            sheet.Cancel(archived||stale?"关闭":pending?"稍后":"取消");
            if(!archived && !stale) {
                var submit=sheet.ActionButton(document?"确认更新":revision?(supplement?"确认补充":"确认替换"):pending?(targeted?"确认修改":"确认入库"):"保存",async()=>{
                    debounce.Stop();
                    if(String.IsNullOrWhiteSpace(body.Text)) {sheet.Fail("请填写需要保存的正文。");return;}
                    await suggest(true);
                    var selected=KeyOf(typeBox).Split('/');
                    string kind=selected[0],sub=selected[1];
                    var scenes=personal()?new string[0]:Tags(context.Text);
                    if(scope()=="scene" && scenes.Length==0) {
                        if(advance.Visibility!=Visibility.Visible)expand();
                        sheet.Fail("请填写适用场景，或更改可见范围。");return;
                    }
                    var edits=new Map {
                        {"kind",kind},{"subtype",sub},{"scenes",scenes},{"title",name.Text.Trim()},
                        {"body",body.Text==originalBody?row.S("body"):body.Text},
                        {"group",group.Text},{"when",when.Text==originalWhen?row.S("when"):when.Text},
                        {"except",except.Text==originalExcept?row.S("except"):except.Text},{"files",files}
                    };
                    string[] confirmedReaders=null;
                    if(scope()=="agents"){
                        var selectedReaders=additions.Where(pair=>pair.Value.IsChecked==true).Select(pair=>pair.Key).ToArray();
                        if(initialScope!="agents")confirmedReaders=eligibleReaders.Select(l=>l.S("id")).ToArray();
                        else if(selectedReaders.Length>0)confirmedReaders=selectedReaders;
                    }
                    if(pending) {
                        saved=await db.Call("decide",new{id=row.S("id"),revision=row.N("revision"),action="approve",scope=scope(),changes=edits,
                            confirmedReaders,projectId=routing&&!personal()?KeyOf(folder):""});
                    } else {
                        if(confirmedReaders!=null)edits["confirmedReaders"]=confirmedReaders;
                        edits["evidence"]=evidence.Text==originalEvidence?row.S("evidence"):evidence.Text;
                        if(saveOriginal!=null && saveOriginal.IsChecked==true){
                            var note=evidence.Text;
                            string raw=row.S("original");
                            string combined=(row.Yes("fromReply")?"Agent 回复\n":"")+raw+
                                (String.IsNullOrWhiteSpace(note)?"":"\n\n私人备注\n"+note);
                            if(combined.Length>64000){sheet.Fail("原文与私人备注合计过长，请缩短备注。");return;}
                            edits["evidence"]=combined;
                            edits["original"]=(row.Yes("fromReply")?"Agent 回复\n":"")+raw;
                        }
                        edits["projectId"]=KeyOf(folder); edits["scope"]=scope();
                        if(!fresh){edits["id"]=row.S("id");edits["revision"]=row.N("revision");}
                        saved=await db.Call("save",edits);
                    }
                    done="save";sheet.Done();
                },"main","Check");
                Id(submit,"commit");
                submit.ToolTip="Ctrl+Enter";
                Shortcut(sheet,Key.Enter,()=>{
                    if(!sheet.Busy && submit.IsEnabled)submit.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
                });
            }
            sheet.Loaded+=delegate{if(draft)body.Focus();};
            sheet.ShowDialog();
            if(imported!=null){await Edit(imported,null);return;}
            if(!sheet.Committed || saved==null)return;
            await Reload(true);
            if(done=="undo"){Say("已撤销上一次修改");return;}
            if(done=="reject"){Say("已忽略，可从归档找回","撤销",()=>Decision(saved,"undo"));return;}
            if(done=="separate"){Say("原话已单独保存，仅自己可见","撤销",()=>Decision(saved,"undo"));return;}
            if(revision){Say("已更新，旧内容保留在版本记录中","撤销",()=>Decision(saved,"undo"));return;}
            if(fresh) {
                Say("已保存至"+Kind(saved.S("kind"))+"  ·  "+Scope(saved.S("scope")),"查看",()=>OpenRecord(saved.S("id")));
            }else if(!pending && saved.N("revision")==row.N("revision"))Say("内容未变化");
            else Say("已存入"+Kind(saved.S("kind"))+"，"+Scope(saved.S("scope"))+"可见","撤销",()=>Decision(saved,"undo"));
        }
    }
}
