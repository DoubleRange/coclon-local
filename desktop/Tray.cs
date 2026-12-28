using System;
using System.Collections.Generic;
using System.Linq;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;
using Forms=System.Windows.Forms;
using Map=System.Collections.Generic.Dictionary<string,object>;

namespace Coclon {
    sealed class Reminder : Surface {
        readonly DispatcherTimer timer=new DispatcherTimer{Interval=TimeSpan.FromSeconds(22)};
        Reminder(string title) {
            Title=title;
            WindowStyle=WindowStyle.None;AllowsTransparency=true;Background=Brushes.Transparent;
            ResizeMode=ResizeMode.NoResize;ShowInTaskbar=false;Topmost=true;ShowActivated=false;
            Width=Math.Min(392,SystemParameters.WorkArea.Width-28); SizeToContent=SizeToContent.Height;
        }
        Button Dismiss(){
            var close=Tiny("",Close,"X");
            Id(close,"dismiss","关闭");close.ToolTip="关闭";
            return close;
        }
        public Reminder(string message,string option,Func<Task> run):this("可可龙") {
            timer.Interval=TimeSpan.FromSeconds(7);
            var action=Go(option,async()=>{Close();await run();},"plain");
            Id(action,"undo-receipt",option);
            action.Content=One(option,13.5,"pine",true);
            action.Padding=new Thickness(8,4,8,4);
            var body=Apart(Space(Txt(message,13.5),0,4,0,9),Row(action,Dismiss()));
            var line=new DockPanel();line.Children.Add(Logo(23));line.Children.Add(body);
            Mount(line,new Thickness(15,9,7,9));
        }
        public Reminder(Map m,string type,Func<Task> open,Func<Task> ignore,Func<Task> collect,bool example=false)
            :this(example?"提醒预览":"可可龙提醒") {
            var top=Apart(Row(Logo(21),Space(Txt(example?"可可龙   ·   提醒预览":"可可龙",13,"pine",true),0,0,0,8)),
                Dismiss());
            var total=m.N("count");
            if(!example && m.S("subtype")=="profile")timer.Interval=TimeSpan.FromSeconds(60);
            string title=total>1?"有 "+total+" 条建议等你确认":m.S("subtype")=="insight"?"有一段感悟值得留下吗？":
                m.S("kind")=="skill"?"要把这个方法保存为技能吗？":m.S("subtype")=="character"?"有一条关于自己的新认识":
                m.S("subtype")=="taste"?"要记住这个审美偏好吗？":"有一条"+type+"建议待确认";
            bool local=m.Yes("localSkills");
            if(m.Yes("multi"))title="有个习惯值得记住吗？";
            if(local)title="发现 "+total+" 项本机技能";
            var question=Heading(title,20);
            bool full=m.Yes("fullPreview") && m.S("preview")!="";
            string preview=full?m.S("preview"):total>1?"已合并同一时段的建议，方便你一起核对。":
                m.S("preview")!=""?m.S("preview"):"已按设置隐藏正文。";
            if(!full && m.Yes("organize"))preview=(m.Yes("multi")?"3 条相关输入":"1 条新输入")+"，点击整理才会发给模型。";
            if(!full && local)preview="确认后才会加入技能库。";
            var body=Txt(full?preview:Flat(preview,112),14.5,"ink");
            if(!full && preview.Length>=22 && preview.Length<30)body.MaxWidth=282;
            body.HorizontalAlignment=HorizontalAlignment.Left;
            FrameworkElement content=body;
            if(full){
                var reader=Scroll(body);
                reader.MaxHeight=Math.Max(48,Math.Min(272,SystemParameters.WorkArea.Height-275));
                Id(reader,"reminder-content","提醒正文");
                content=reader;
                if(preview.Length>112 || total>1 || preview.Contains("\n"))timer.Interval=TimeSpan.FromSeconds(60);
            }
            Button secondary=null;
            var actions=Row();
            if(example) {
                actions.Children.Add(Btn("知道了",Close,"main"));
            } else {
                if(total==1 && m.S("preview")!="" && m.Yes("canSave")) {
                    secondary=Go("忽略",async()=>{Close();await ignore();},"muted");
                    actions.Children.Add(Go("调整",async()=>{Close();await open();},"outline"));
                    actions.Children.Add(Space(Go("仅自己保存",async()=>{Close();await collect();},"main"),0,0,0,8));
                } else {
                    secondary=Btn("稍后",Close,"plain");
                    string action=local?"查看技能":m.Yes("organize")?"整理并查看":"查看建议";
                    var review=Go(action,async()=>{Close();await open();},"main");
                    Id(review,local?"view-skills":"review-alert",action);
                    actions.Children.Add(review);
                }
            }
            string context=example?"示例内容，仅供预览":total>1?"待确认":m.Join("scenes")==""?Kind(m.S("kind"))+"  ·  "+type:type+"  ·  "+m.Join("scenes");
            if(full && m.Yes("organize"))context="点「整理并查看」才会发送给模型";
            if(full && local)context="确认后才会加入技能库";
            var buttons=Apart(secondary==null?(FrameworkElement)new Border():AtLeft(secondary),Right(actions));
            if(secondary!=null)secondary.Padding=new Thickness(2,4,9,4);
            var group=Col(top,Line(7,10),Space(question,0,0,6),content,local&&!full?null:Space(One(context,13,"pine"),8),Line(12,10),buttons);
            Mount(group,new Thickness(18,9,18,13));
        }
        void Mount(FrameworkElement group,Thickness padding) {
            var outer=Box(group,"paper",17,12,"edge");
            outer.Padding=padding;
            var shadow=Box(null,"paper",0,12);
            shadow.Effect=new System.Windows.Media.Effects.DropShadowEffect{Color=Color.FromRgb(42,40,30),Opacity=.18,BlurRadius=19,ShadowDepth=4,Direction=270};
            var holder=new Grid();holder.Children.Add(shadow);holder.Children.Add(outer);
            Content=Space(holder,13,13,13,13);
            WindowStartupLocation=WindowStartupLocation.Manual;
            Left=SystemParameters.WorkArea.Right-Width-8;
#if CHECK
            Left=-2360;
#endif
            Top=SystemParameters.WorkArea.Bottom-320;
            SizeChanged+=delegate{Top=SystemParameters.WorkArea.Bottom-ActualHeight-6;};
            PreviewKeyDown+=delegate(object sender,KeyEventArgs e){if(e.Key==Key.Escape)Close();};
            MouseEnter+=delegate{timer.Stop();};
            MouseLeave+=delegate{timer.Start();};
            timer.Tick+=delegate{if(!IsMouseOver)Close();};
            Closed+=delegate{timer.Stop();};
            timer.Start();
        }
    }

    sealed partial class Shell {
        Forms.NotifyIcon tray;
        Forms.ToolStripMenuItem pauseItem, muteItem, inboxItem;
        bool changingCapture;
        bool Paused {get{return changingCapture || Settings.Yes("capturePaused");}}
        System.Drawing.Icon appIcon;
        readonly DispatcherTimer poll=new DispatcherTimer{Interval=TimeSpan.FromMilliseconds(1700)};
        bool ticking, backgroundError, fromAlert;
        long latestVersion=-1;
        Reminder popup;
        bool hiddenNotified;
        [DllImport("shell32.dll")]
        static extern int SHQueryUserNotificationState(out int state);
        static bool DesktopAvailable(){
            int mode;
            try {return SHQueryUserNotificationState(out mode)==0 && mode==5;}
            catch (EntryPointNotFoundException) {return false;}
        }

        void StartTray() {
            using(var input=Bundle.Resource("logo"))appIcon=new System.Drawing.Icon(input,32,32);
            tray=new Forms.NotifyIcon{Icon=appIcon,Text="可可龙",Visible=true};
            var menu=new Forms.ContextMenuStrip{ShowImageMargin=false};
            menu.Items.Add("打开可可龙",null,delegate{BringBack();});
            menu.Items.Add("上一条",null,async delegate{BringBack();if(IsEnabled)await Guard(LastMessage);});
            menu.Items.Add("记一笔",null,async delegate{
                if(!IsEnabled){BringBack();return;}
                BringBack();await Guard(()=>Edit(null,null));
            });
            inboxItem=new Forms.ToolStripMenuItem("待确认");
            inboxItem.Click+=async delegate{BringBack();if(IsEnabled)await Guard(()=>ShowPage("pending"));};
            menu.Items.Add(inboxItem);
            menu.Items.Add(new Forms.ToolStripSeparator());
            pauseItem=new Forms.ToolStripMenuItem("暂停采集和发送");
            pauseItem.Click+=async delegate{await Guard(ToggleCapture);};
            menu.Items.Add(pauseItem);
            muteItem=new Forms.ToolStripMenuItem("仅静音一小时");
            muteItem.ToolTipText="继续判断并整理消息，只关闭弹窗";
            muteItem.Click+=async delegate{await Guard(ToggleQuiet);};
            menu.Items.Add(muteItem);
            menu.Items.Add("设置",null,async delegate{BringBack();if(IsEnabled)await Guard(()=>ShowPage("settings"));});
            menu.Items.Add(new Forms.ToolStripSeparator());
            menu.Items.Add("退出可可龙",null,delegate{Quit();});
            tray.ContextMenuStrip=menu;
            tray.MouseClick+=delegate(object sender,Forms.MouseEventArgs e) {if(e.Button==Forms.MouseButtons.Left)BringBack();};
            UpdateTray();
            poll.Tick+=async delegate{await Tick();};
            poll.Start();
        }
        void UpdateTray(){
            if(tray==null || state==null)return;
            var pending=state.M("tally").N("pending");
            tray.Text="可可龙"+(pending==0?"  ·  在本机运行":"  ·  "+pending+" 条待确认");
            inboxItem.Text="待确认（"+pending+"）";
            if(Paused)tray.Text="可可龙  ·  采集和发送已暂停";
            pauseItem.Text=changingCapture?"正在切换…":Paused?"恢复采集和发送":"暂停采集和发送";
            pauseItem.Enabled=!changingCapture;
            muteItem.Enabled=!Paused;
            muteItem.Text=(!Settings.Yes("alerts") || Settings.N("pausedUntil")>DateTimeOffset.UtcNow.ToUnixTimeMilliseconds())?"恢复提醒":"仅静音一小时";
        }
        void StopTray() {
            poll.Stop();
            if(popup!=null)popup.Close();
            if(tray!=null){tray.Visible=false;tray.ContextMenuStrip.Dispose();tray.Dispose();tray=null;}
            if(appIcon!=null)appIcon.Dispose();
        }
        void AfterHide(){
            if(!hiddenNotified && tray!=null && Settings.Yes("alerts") && DesktopAvailable()) {
                hiddenNotified=true;
                tray.ShowBalloonTip(3000,"可可龙正在后台运行","点击托盘图标可重新打开，右键可暂停采集和发送或退出。",Forms.ToolTipIcon.None);
            }
        }
        void Quit() {
            if(!IsEnabled) {BringBack();return;}
            exiting=true;
            Application.Current.Shutdown();
        }
        async Task ToggleCapture() {
            if(changingCapture || exiting)return;
            bool paused=!Settings.Yes("capturePaused");
            changingCapture=true;
            // Stop in-flight HTTP/CLI work before awaiting the serial bridge.
            DisableRunningModel();
            if(popup!=null)popup.Close();
            readyGroup=null;
            UpdateTray();
            try {
                await db.Call("pauseCapture",new{paused});
                Settings["capturePaused"]=paused;
                if(!paused && model!=null && model.Multi)
                    await db.Call("semanticMode",new{since=model.Since});
            } finally {
                changingCapture=false;
                UpdateTray();
            }
            await Reload(true);
            if(IsVisible)Say(paused?"已暂停采集和自动发送，未发送的任务已清除":"已恢复，仅处理现在起的新消息");
        }
        async Task ToggleQuiet() {
            bool resume=!Settings.Yes("alerts") || Settings.N("pausedUntil")>DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            await db.Call("settings",new{alerts=true,pausedUntil=resume?0:DateTimeOffset.UtcNow.AddHours(1).ToUnixTimeMilliseconds()});
            if(popup!=null)popup.Close();
            await Reload(true);
            if(IsVisible) Say(resume?"已恢复提醒":"已静音一小时，采集与自动发送不变");
        }
        async Task Tick() {
            if(ticking || exiting || state==null || changingCapture)return;
            ticking=true;
            try {
                bool allow=!Paused && popup==null && DesktopAvailable() && OwnedWindows.Count==0;
                var t=await RankPoll(allow);
                if(exiting || t.Count==0)return;
                // If Stop arrived between ticks, wake just after its deadline.
                // A fast one-off wake must not turn into a busy poll.
                long due=t.N("nextDue");
                long delay=due>0?Math.Max(80L,Math.Min(1700L,due-DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()+20)):1700;
                poll.Interval=TimeSpan.FromMilliseconds(delay);
                if(backgroundError){backgroundError=false;Say("已重新连接本机资料库");}
                bool changed=t.N("version")!=latestVersion || state.M("tally").N("pending")!=t.N("pending");
                var until=Settings.N("pausedUntil");
                if(until>0 && until<=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()){
                    await db.Call("settings",new{pausedUntil=0}); changed=true;
                }
                if(changed && IsEnabled) {
                    latestVersion=t.N("version");
                    if(page=="pending" && (search==null || !search.IsKeyboardFocused))await Reload(true);
                    else {
                        state=await db.Call("state");Sidebar();UpdateTray();
                        if(page=="links")await Reload(true);
                    }
                }
                if(Paused)return;
                if(t.M("alert")!=null && !exiting) {
                    if(popup==null && DesktopAvailable() && OwnedWindows.Count==0)await DisplayAlert(t);
                } else if(allow && popup==null && (due==0 || due>DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()+2000)) {
                    await CheckForSkills();
                }
            } catch {
                poll.Interval=TimeSpan.FromMilliseconds(1700);
                if(!backgroundError && !exiting) {
                    backgroundError=true;
                    if(tray!=null)tray.Text="可可龙  ·  正在重连";
                    if(IsVisible) Say("暂时无法读取资料，正在重连。");
                }
            } finally {ticking=false;}
        }
        async Task DisplayAlert(Map batch) {
            var alert=batch.M("alert");
            var service=model;
            bool automatic=service!=null && service.AutoRoute && alert.Yes("autoRoute");
            var view=new Map(alert);
            if(automatic){view.Remove("organize");view["canSave"]=false;}
            var rendered=new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            Notify(view,false,rendered);
            if(!await rendered.Task || exiting)return;
            var receipt=await db.Call("delivered",new{ticket=batch.S("delivery")});
            if(!Paused && automatic && receipt.Yes("ok") && service==model && !exiting &&
                popup!=null && popup.IsVisible && OwnedWindows.Count==0){
                routingId=alert.S("id");
                routingTask=RouteAlert(alert);
            }
        }
        async Task FromAlert(Func<Task> action){
            bool last=fromAlert;
            fromAlert=true;
            try{await action();}finally{fromAlert=last;}
        }
        void Notify(Map m,bool preview,TaskCompletionSource<bool> rendered=null) {
            if(popup!=null)popup.Close();
            popup=new Reminder(m,m.Yes("localSkills")?"技能":Subtype(m.S("kind"),m.S("subtype")),async()=>{
                if(!IsEnabled || OwnedWindows.Count!=0){BringBack();return;}
                if(m.Yes("localSkills")){BringBack();await ShowPage("skill");return;}
                if(m.Yes("organize")) {await FromAlert(()=>OrganizeAndOpen(m));return;}
                if(m.N("count")==1) {
                    if(WindowState==WindowState.Minimized)Hide();
                    await FromAlert(()=>OpenRecord(m.S("id")));
                } else {BringBack();await ShowPage("pending");}
            },()=>FromAlert(()=>Decision(m,"reject")),()=>FromAlert(async()=>{
                var result=await db.Call("decide",new{id=m.S("id"),revision=m.N("revision"),action="approve",scope="private"});
                await Reload(true);
                Say("已存入"+Kind(result.S("kind"))+"，仅自己可见","撤销",()=>Decision(result,"undo"));
            }),preview);
            if(rendered!=null){
                var window=popup;
                window.ContentRendered+=delegate{rendered.TrySetResult(window.IsVisible);};
                window.Closed+=delegate{rendered.TrySetResult(false);};
            }
            popup.Closed+=delegate{popup=null;};
            popup.Show();
        }
        void Receipt(string message,string option,Func<Task> run) {
            if(popup!=null)popup.Close();
            popup=new Reminder(message,option,run);
            popup.Closed+=delegate{popup=null;};
            popup.Show();
        }
        void PreviewAlert() {
            Notify(new Map{{"count",1},{"kind","judgment"},{"subtype","taste"},
                {"fullPreview",Settings.Yes("fullPreview")},{"preview",Settings.Yes("showText")?"生活短片转场时，保留自然的现场声，少用电子音效。":""}},true);
        }
    }
}
