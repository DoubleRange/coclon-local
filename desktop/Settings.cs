using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using Microsoft.Win32;
using Map=System.Collections.Generic.Dictionary<string,object>;

namespace Coclon {
    sealed partial class Shell {
        void DisplaySettings() {
            header.Children.Add(Heading("设置",28));
            view.Children.Add(Space(Apart(Heading("后台提醒",19),Tiny("预览提醒",PreviewAlert,"Bell")),20,0,5));
            view.Children.Add(Line(0,5));
            var pause=Go(Paused?"恢复":"暂停",ToggleCapture,"muted",Paused?"Bell":"BellOff");
            Id(pause,"pause-capture");
            view.Children.Add(ListLine(Col(Txt(Paused?"采集和自动发送已暂停":"采集和自动发送"),Hint(Paused?"恢复后只处理新消息。":"暂停会清除临时预览和未发送的任务。")),pause,4));
            var alerts=new CheckBox{IsChecked=Settings.Yes("alerts"),VerticalAlignment=VerticalAlignment.Center};
            var preview=Select(new[]{new Choice("hidden","隐藏正文"),new Choice("short","简短预览"),new Choice("full","完整显示")},
                Settings.Yes("fullPreview")?"full":Settings.Yes("showText")?"short":"hidden");
            preview.Width=130;
            Id(alerts,"alerts","允许提醒");Id(preview,"show-text","提醒正文");
            RoutedEventHandler onAlerts=async delegate{await Guard(async()=>{
                await db.Call("settings",new{alerts=alerts.IsChecked==true,pausedUntil=0});if(popup!=null)popup.Close();await Reload(true);
            });};
            preview.SelectionChanged+=async delegate{await Guard(async()=>{
                string mode=KeyOf(preview);
                if(popup!=null)popup.Close();
                await db.Call("settings",new{showText=mode!="hidden",fullPreview=mode=="full"});
                await Reload(true);
            });};
            alerts.Checked+=onAlerts;alerts.Unchecked+=onAlerts;
            var until=Settings.N("pausedUntil");
            var note=until>DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()?"  ·  已静音至 "+Settings.Time("pausedUntil"):"";
            view.Children.Add(Space(Apart(Col(Txt("允许提醒"+note),Hint("关闭只静音，不改变采集和发送。")),alerts),2,1,4));
            view.Children.Add(Space(Apart(Col(Txt("提醒正文"),Hint("完整显示包括个人资料和感悟。长文可在弹窗内滚动。")),preview),5,1,4));
            var quiet=Settings.N("quietStart")<0?"未设置":Hour(Settings.N("quietStart"))+" – "+Hour(Settings.N("quietEnd"));
            var setQuiet=Go(quiet,QuietHours,"muted","ChevronRight");Id(setQuiet,"quiet-hours","免打扰时段");
            view.Children.Add(ListLine(Txt("免打扰时段"),setQuiet,6));
            view.Children.Add(Space(Heading("识别",19),20,0,11));
            view.Children.Add(Line(0,0));
            var decisionLabel=" · 百炼决策";
#if DEV
            bool accountMode=account!=null && model!=null && model.Workspace=="account-preview";
            if(accountMode)decisionLabel=" · 免费决策";
#endif
            var api=Go(model==null?"仅本机":Flat(model.Model,26)+(model.DecisionSince>0?decisionLabel:model.AutoRoute?" · 后台归类":model.Multi?" · 多轮识别":model.Since>0?" · 按需整理":" · 手动使用"),ModelSettings,"muted","ChevronRight");
            Id(api,"configure-model","自定义模型 API");
            view.Children.Add(ListLine(Txt("自定义模型 API"),api));
            var second=Go(secondModel==null?"添加":ModelLabel(secondModel),()=>ModelSettings(true),"muted","ChevronRight");
            Id(second,"second-model");
            var advanced=Col(ListLine(Txt("第二个整理接口"),second));
            advanced.Visibility=Visibility.Collapsed;
            var more=Tiny("更多接口与暂存设置",null,"ChevronRight");
            Id(more,"additional-settings");
            more.Click+=delegate{
                bool open=advanced.Visibility!=Visibility.Visible;
                advanced.Visibility=open?Visibility.Visible:Visibility.Collapsed;
                more.Content=One(open?"收起更多设置":"更多接口与暂存设置",14,"pine",false);
            };
            var recentToggle=new CheckBox{IsChecked=state.M("recent").Yes("other"),VerticalAlignment=VerticalAlignment.Center};
            Id(recentToggle,"recent-events","暂存事件消息");
            recentToggle.Click+=async delegate{await Guard(async()=>{
                bool enabled=recentToggle.IsChecked==true;
                if(enabled && !Confirm(this,"仅接收已授权事件范围内的新输入，以及客户端提供的最终回复。最近一轮只在内存中保留 30 分钟。回复只供手动整理。","暂存其他 Agent 的上一条")){recentToggle.IsChecked=false;return;}
                await db.Call("toggleRecent",new{enabled,confirm=true});
                await Reload(true);
            });};
            advanced.Children.Add(ListLine(Col(Txt("暂存其他 Agent 的上一条"),Hint("仅适用于已接入的新版事件，回复视客户端支持而定。")),recentToggle));
            string issue=modelError;
#if DEV
            if(accountMode && !Paused) {
                if(account.IsStatusMessage(issue) || issue=="请重新连接可可龙账号。")issue="";
                var action=account.Connected?Go("刷新额度",RefreshAccountQuota,"muted","RefreshCw"):
                    Go("重新连接",ModelSettings,"muted","ChevronRight");
                Id(action,"account-quota-action");
                if(account.Connected)action.ToolTip="只查询账号额度，不发送消息或调用模型。";
                view.Children.Add(ListLine(Hint(account.Summary),action,4));
            }else
#endif
            if(model!=null && model.DecisionSince>0) {
                var decisionStatus="百炼先判断，"+ModelLabel(model)+" 整理入选内容。你确认后才保存。";
                if(modelError=="" && !Paused)view.Children.Add(Hint(decisionStatus));
            }else if(rankState=="ready")view.Children.Add(Hint("已启用本机提醒排序。"));
            if((model==null || model.DecisionSince==0) && (rankState=="error" || (rankState=="missing" && model!=null && model.Multi)))
                view.Children.Add(Hint("本机排序模型不可用。仅提醒明确表达的内容，多轮识别已暂停。"));
            view.Children.Add(AtLeft(more));
            view.Children.Add(advanced);
            var discover=new CheckBox{IsChecked=Settings.Yes("skillDiscovery"),VerticalAlignment=VerticalAlignment.Center};
            Id(discover,"discover-skills","发现本机技能");
            discover.Click+=async delegate{await Guard(async()=>{
                await db.Call("settings",new{skillDiscovery=discover.IsChecked==true});
                skillCheck=DateTime.UtcNow;
                await Reload(true);
            });};
            view.Children.Add(ListLine(Col(Txt("发现本机技能"),Hint("检查 Agent 的技能目录，导入前由你确认。")),discover));
            if(issue!="")view.Children.Add(Space(Txt(issue,13,"warm"),6));
            view.Children.Add(Space(Heading("本机资料",19),20,0,11));
            view.Children.Add(Line(0,3));
            var backup=Go("",BackupDialog,"muted","ChevronRight");Id(backup,"vault","备份与恢复");
            backup.Content=Apart(One("备份与恢复"),IconOf("ChevronRight",16));
            backup.HorizontalContentAlignment=HorizontalAlignment.Stretch;backup.Padding=new Thickness(0,4,11,4);
            view.Children.Add(Space(backup,7,0,1));
            var folder=Btn("打开文件夹",()=>OpenFolder(Bundle.Home),"muted","FolderOpen");
            view.Children.Add(ListLine(Txt("资料目录"),folder,7));
            var quit=Btn("退出可可龙",Quit,"muted");Id(quit,"quit");
            var license=Tiny("可可龙  1.12.0",()=>OpenFolder(System.IO.Path.Combine(Bundle.Runtime,"vendor")),"Info");
            license.ToolTip="查看开源组件许可";
            view.Children.Add(Space(Apart(AtLeft(license),quit),20));
        }
#if DEV
        async Task RefreshAccountQuota(){
            var previous=model;
            if(Paused || previous==null || previous.Workspace!="account-preview" || !account.Connected)return;
            try{
                await account.Status(System.Threading.CancellationToken.None);
                if(model==previous && account.IsStatusMessage(modelError))modelError="";
            }catch {
                if(model==previous && !exiting && page=="settings" && account.Connected)
                    Say("额度刷新失败，请稍后重试。");
            }
            if(model==previous && !exiting && page=="settings")await Reload(true);
        }
#endif
        static void OpenFolder(string path){
            Process.Start(new ProcessStartInfo{FileName=path,UseShellExecute=true,Verb="open"});
        }
        static string Hour(long value){return value.ToString("00")+":00";}
        async Task QuietHours(){
            var win=new Sheet(this,"免打扰时段",490,313);
            var hours=Enumerable.Range(0,24).Select(h=>new Choice(h.ToString(),Hour(h))).ToArray();
            bool current=Settings.N("quietStart")>=0;
            var from=Select(hours,current?Settings.S("quietStart"):"22");
            var to=Select(hours,current?Settings.S("quietEnd"):"8");
            Id(from,"quiet-from");Id(to,"quiet-to");
            win.Add(Heading(win.Title),Space(Hint("这段时间只收建议，不弹提醒。"),5),Space(Pair(Field("开始",from),Field("结束",to)),9));
            if(current)win.ActionButton("关闭免打扰",async()=>{
                await db.Call("settings",new{quietStart=-1,quietEnd=-1});win.Done();
            },"muted",null,true);
            win.Cancel();
            var save=win.ActionButton("保存",async()=>{
                if(from.SelectedIndex==to.SelectedIndex){win.Fail("开始和结束时间应不同。");return;}
                await db.Call("settings",new{quietStart=from.SelectedIndex,quietEnd=to.SelectedIndex});
                if(popup!=null)popup.Close();
                win.Done();
            }); Id(save,"save-quiet");
            win.ShowDialog();
            if(win.Committed)await Reload(true);
        }
        static PasswordBox SecretBox(string id,string label){
            var input=new PasswordBox{MaxLength=256,FontSize=15,Padding=new Thickness(10,5,10,5),BorderThickness=new Thickness(0),Background=B("paper"),MinHeight=32};
            Id(input,id,label);return input;
        }
        async Task BackupDialog() {
            var win=new Sheet(this,"备份与恢复",518,488);
            var mode=Select(new[]{new Choice("save","备份到文件"),new Choice("recover","从文件恢复")});
            Id(mode,"backup-mode","备份操作");
            var pass=SecretBox("backup-key","备份口令");
            var repeat=SecretBox("backup-key-again","再次输入口令");
            var check=Field("再次输入口令",Box(repeat,"paper",1,7,"edge"));
            var help=Hint("备份包含资料和历史版本，不含连接和密钥。");
            var hint=Hint("请保管好口令，遗失后无法恢复。");
            win.Add(Heading(win.Title),Space(help,6),Space(mode,17),Field("备份口令（至少 8 个字符）",Box(pass,"paper",1,7,"edge")),check,
                Space(LabelIcon(hint,"LockKeyhole"),19));
            win.Cancel();
            string filter="可可龙加密备份|*.coclon";
            Map result=null;
            var save=win.ActionButton("选择保存位置",async()=>{
                if(pass.Password.Trim().Length<8){win.Fail("请设置至少 8 个字符的口令。");return;}
                if(pass.Password!=repeat.Password){win.Fail("两次口令不同，请重新核对。");return;}
                var dialog=new SaveFileDialog{Title="保存加密备份",FileName="可可龙-"+DateTime.Now.ToString("yyyyMMdd-HHmmss")+".coclon",DefaultExt=".coclon",
                    Filter=filter,AddExtension=true,OverwritePrompt=false,RestoreDirectory=true};
                if(dialog.ShowDialog(win)!=true)return;
                hint.Text="正在加密并核对文件…";
                try{result=await db.Call("backup",new{file=dialog.FileName,password=pass.Password});win.Done();}
                finally{hint.Text="请保管好口令，遗失后无法恢复。";}
            });
            var recover=win.ActionButton("选择备份文件",async()=>{
                if(pass.Password.Trim().Length<8){win.Fail("请填写备份口令。");return;}
                var dialog=new OpenFileDialog{Title="选择备份",Filter=filter,CheckFileExists=true,RestoreDirectory=true};
                if(dialog.ShowDialog(win)!=true)return;
                var file=dialog.FileName;
                var password=pass.Password;
                var preview=await db.Call("inspect",new{file,password});
                if(!Confirm(win,"备份时间  "+preview.Time("created")+"\n共 "+preview.N("projects")+" 个项目、"+preview.N("records")+" 条记录，包含 "+preview.N("versions")+" 个历史版本。\n\n将在新项目中恢复为仅自己可见的副本，不覆盖现有内容。","核对备份"))return;
                result=await db.Call("recover",new{file,password,confirm=true,stamp=preview.S("stamp")});
                win.Done();
            });
            recover.Visibility=Visibility.Collapsed;
            mode.SelectionChanged+=delegate{
                bool add=KeyOf(mode)=="save";
                help.Text=add?"备份包含资料和历史版本，不含连接和密钥。":"将另建项目，所有恢复的记录仅自己可见。";
                hint.Text=add?"请保管好口令，遗失后无法恢复。":"恢复后保留历史版本。旧修订建议将作为独立建议。";
                check.Visibility=save.Visibility=add?Visibility.Visible:Visibility.Collapsed;
                recover.Visibility=add?Visibility.Collapsed:Visibility.Visible;
                win.Error.Visibility=Visibility.Collapsed;
            };
            win.ShowDialog();
            pass.Clear();repeat.Clear();
            if(win.Committed){
                await Reload(true);
                Say(KeyOf(mode)=="save"?"已加密备份 "+result.N("records")+" 条记录":"已恢复 "+result.N("records")+" 条记录，仅自己可见");
            }
        }
    }
}
