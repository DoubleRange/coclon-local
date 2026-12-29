using System;
using System.IO;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Input;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using Map=System.Collections.Generic.Dictionary<string,object>;

namespace Coclon {
    static class Checks {
        internal static readonly string Folder=Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,@"..\check"));
        public static void Log(string text){
            Directory.CreateDirectory(Folder);
            File.AppendAllText(Path.Combine(Folder,"ui.log"),DateTime.UtcNow.ToString("HH:mm:ss.fff")+" "+text+Environment.NewLine);
        }
        public static void Fail(Exception ex){
            Log(ex.ToString());
            if(Application.Current!=null)Application.Current.Shutdown(3);
            Environment.ExitCode=3;
        }
        public static void Assert(bool ok,string msg){
            if(!ok)throw new Exception(msg);
            Log("PASS "+msg);
        }
        public static async Task Run(Shell shell,Bridge bridge,string[] args){
            Log("starting isolated QA");
            await shell.Scenarios(args);
            Log("UI OK");
        }
        public static async Task Shot(Window window,string name){
            await Dispatcher.Yield(DispatcherPriority.ApplicationIdle);
            window.UpdateLayout();
            var root=(FrameworkElement)window.Content;
            var width=(int)Math.Round(root.ActualWidth+root.Margin.Left+root.Margin.Right);
            var height=(int)Math.Round(root.ActualHeight+root.Margin.Top+root.Margin.Bottom);
            var image=new RenderTargetBitmap(width,height,96,96,PixelFormats.Pbgra32);
            image.Render(window);
            var encoder=new PngBitmapEncoder();
            encoder.Frames.Add(BitmapFrame.Create(image));
            using(var file=File.Create(Path.Combine(Folder,name+".png")))encoder.Save(file);
            Log("image "+name+" "+width+"x"+height);
        }
        public static IEnumerable<T> Tree<T>(DependencyObject obj) where T:DependencyObject{
            if(obj is T)yield return obj as T;
            int n=VisualTreeHelper.GetChildrenCount(obj);
            for(int i=0;i<n;i++)foreach(T item in Tree<T>(VisualTreeHelper.GetChild(obj,i)))yield return item;
        }
        public static T Find<T>(DependencyObject root,string id) where T:FrameworkElement{
            var x=Tree<T>(root).FirstOrDefault(o=>AutomationProperties.GetAutomationId(o)==id);
            if(x==null)throw new Exception("control missing "+id);
            return x;
        }
        public static Button Named(DependencyObject root,string name){
            var b=Tree<Button>(root).FirstOrDefault(x=>x.IsVisible && AutomationProperties.GetName(x)==name);
            if(b==null)throw new Exception("button missing "+name);
            return b;
        }
        public static void Press(Button b){
            if(!b.IsEnabled || !b.IsVisible)throw new Exception("disabled/hidden button "+AutomationProperties.GetName(b));
            b.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        }
        public static void PressControl(Window window,Key key){
            var binding=window.InputBindings.OfType<KeyBinding>().Single(b=>b.Key==key && b.Modifiers==ModifierKeys.Control);
            var command=(RoutedCommand)binding.Command;
            Assert(command.CanExecute(null,window) && binding.CommandTarget==window,"D3 Ctrl+"+key.ToString()+" command available");
            command.Execute(null,window);
        }
        public static async Task Until(Func<bool> ready,string msg,int timeout=5500){
            var timer=System.Diagnostics.Stopwatch.StartNew();
            while(!ready()){if(timer.ElapsedMilliseconds>timeout)throw new Exception(msg);await Task.Delay(25);}
        }
    }
    sealed partial class Shell {
        void Inspect(string title,Func<Sheet,Task> run){
            Dispatcher.BeginInvoke(new Action(async()=>{
                try{
                    await Checks.Until(()=>Application.Current.Windows.OfType<Sheet>().Any(s=>s.Title==title && s.IsVisible),"missing sheet "+title);
                    var modal=Application.Current.Windows.OfType<Sheet>().Single(s=>s.Title==title&&s.IsVisible);
                    await Dispatcher.Yield(DispatcherPriority.ApplicationIdle);
                    modal.UpdateLayout();
                    await run(modal);
                }catch(Exception ex){Checks.Fail(ex);}
            }),DispatcherPriority.ApplicationIdle);
        }
        public async Task Scenarios(string[] args){
            CheckDocumentExport();
            poll.Stop();
            WindowStartupLocation=WindowStartupLocation.Manual;
            Left=-2260; Top=20;ShowInTaskbar=false;ShowActivated=false;Show();
            await Checks.Shot(this,"04-first");
            await ShowPage("settings");
            await Checks.Shot(this,"10-settings");
            Inspect("自定义模型 API",async s=>{await Checks.Shot(s,"11-model");s.Close();});
            await ModelSettings();
            Inspect("免打扰时段",async s=>{await Checks.Shot(s,"17-quiet");s.Close();});
            await QuietHours();
            Inspect("备份与恢复",async s=>{await Checks.Shot(s,"16-backup");s.Close();});
            await BackupDialog();
            if(!Bundle.Isolated)throw new InvalidOperationException();
            string testBin=Path.Combine(Bundle.Home,"test-bin");
            Directory.CreateDirectory(testBin);
            foreach(var file in new[]{"codex.cmd","cursor.exe","dsh.cmd"})File.WriteAllText(Path.Combine(testBin,file),"");
            await ShowPage("pending");
            Checks.Press(Checks.Named(this,"连接 Agent"));
            await Checks.Until(()=>Checks.Tree<Button>(this).Any(b=>AutomationProperties.GetAutomationId(b)=="connect-cursor"),"inbox opens detected clients");
            await Checks.Shot(this,"discovery");
            var consent=ConfirmRemoval(this,"开启全部提醒");
            Checks.Press(Checks.Find<Button>(this,"enable-reminders"));
            await consent;
            await Checks.Until(()=>state.Rows("links").Length==3,"one consent for detected agents");
            var alerts=state.Rows("links");
            Checks.Assert(alerts.All(a=>a.Yes("eventsOnly") && a.Yes("allWorkspaces") && !a.Yes("canRead")),"one click covers all detected agents without read grants");
            await Checks.Shot(this,"reminders-on");
            await CheckBulkContext();
            await CheckRecent();
            foreach(var a in alerts) {
                await db.Call("detachClient",new{id=a.S("id"),confirm=true});
                await db.Call("revoke",new{id=a.S("id")});
            }
            await Reload(true);feedback.Visibility=Visibility.Collapsed;
            Inspect("新建项目",async s=>{
                var box=Checks.Find<TextBox>(s,"project-name");
                string duplicate=ProjectName(DefaultProject);
                box.Text=duplicate;
                Checks.Press(Checks.Find<Button>(s,"save-project"));
                await Checks.Until(()=>!s.Busy,"duplicate validation");
                Checks.Assert(s.Error.IsVisible && box.Text==duplicate && s.IsVisible,"E6 preserve project name on validation failure");
                await Checks.Shot(s,"project-duplicate");
                Checks.Find<TextBox>(s,"project-name").Text="短片计划";
                Checks.Assert(!s.Error.IsVisible,"E6 stale error clears when user edits");
                await Checks.Shot(s,"15-project");
                Checks.Press(Checks.Find<Button>(s,"save-project"));
            });
            await ProjectEditor(null);
            feedback.Visibility=Visibility.Collapsed;
            Checks.Assert(state.Rows("projects").Length==2,"create project");
            Inspect("连接 Agent",async s=>{
                await Checks.Shot(s,"13-new-link");
                Checks.Find<CheckBox>(s,"link-propose").IsChecked=true;
                Checks.Find<CheckBox>(s,"link-hook").IsChecked=true;
                Checks.Find<TextBox>(s,"link-folder").Text=Bundle.Home;
                Inspect("接入 Codex",async config=>{
                    await Checks.Shot(config,"14-setup");
                    Checks.Press(Checks.Find<Button>(config,"install-client"));
                });
                Checks.Press(Checks.Find<Button>(s,"grant"));
            });
            await NewLink();
            feedback.Visibility=Visibility.Collapsed;
            var linked=state.Rows("links").Single();
            Checks.Assert(linked.Yes("automatic") && linked.S("projectId")=="","no project required for new client");
            Checks.Assert(linked.Yes("installed") && File.Exists(Path.Combine(Bundle.Home,"test-client","config.toml")) &&
                File.Exists(Path.Combine(Bundle.Home,"test-client","hooks.json")),"write isolated config");
            await ShowPage("pending");
            await Checks.Shot(this,"34-waiting");
            Checks.Assert(Checks.Tree<TextBlock>(view).Any(t=>t.Text.Contains("等待 Agent 接入")),"pending connection guidance");
            await ShowPage("links");
            var second=await db.Call("connect",new{projectId=DefaultProject,name="Claude Code",canRead=true,canPropose=false});
            await Reload();
            await Checks.Shot(this,"12-connections");
            var cursorConsent=ConfirmRemoval(this,"开启提醒");
            Checks.Press(Checks.Find<Button>(this,"connect-cursor"));
            await cursorConsent;
            await Checks.Until(()=>state.Rows("links").Any(l=>l.S("client")=="cursor"),"open detected client");
            var cursorOnly=state.Rows("links").Single(l=>l.S("client")=="cursor");
            Checks.Assert(cursorOnly.Yes("eventsOnly") && !cursorOnly.Yes("canRead") &&
                !File.Exists(Path.Combine(Bundle.Home,"test-cursor",".cursor","mcp.json")),"individual setup installs only reminders");
            await db.Call("detachClient",new{id=cursorOnly.S("id"),confirm=true});
            await db.Call("revoke",new{id=cursorOnly.S("id")});
            await Reload(true);
            Inspect("连接 Agent",async s=>{
                Checks.Assert(KeyOf(Checks.Find<ComboBox>(s,"client"))=="cursor","detected client preselected");
                Checks.Assert(!Checks.Tree<ComboBox>(s).Any(box=>AutomationProperties.GetAutomationId(box)=="link-project"),"no project selector");
                Checks.Assert(Checks.Find<CheckBox>(s,"link-propose").IsChecked==false,"optional tools default to no proposals");
                await Checks.Shot(s,"detected-cursor");
                s.Close();
            });
            await NewLink("cursor");
            Inspect("管理连接",async s=>{await Checks.Shot(s,"19-manage");s.Close();});
            await ManageLink(linked);
            Inspect("连接 Agent",async s=>{
                var clients=Checks.Find<ComboBox>(s,"client");
                clients.SelectedItem=clients.Items.Cast<Choice>().Single(c=>c.Key=="claude");
                Inspect("接入 Claude Code",async config=>{
                    var code=Checks.Find<TextBox>(config,"connection-text");
                    Checks.Assert(!code.IsVisible && code.Text=="","manual connection text hidden by default");
                    await Checks.Shot(config,"31-manual");
                    Checks.Press(Checks.Named(config,"手动配置"));
                    await Dispatcher.Yield(DispatcherPriority.ApplicationIdle);
                    Checks.Assert(!code.IsVisible && code.Text=="","opening manual options does not reveal credentials");
                    Checks.Press(Checks.Named(config,"查看配置"));
                    Checks.Assert(code.IsVisible && code.Text.Contains("mcpServers"),"manual configuration shown only after request");
                    Checks.Press(Checks.Named(config,"查看配置"));
                    Checks.Assert(code.Text=="","manual configuration cleared after collapse");
                    Checks.Press(Checks.Named(config,"取消并撤销"));
                });
                Checks.Press(Checks.Find<Button>(s,"grant"));
                await Task.FromResult(0);
            });
            await NewLink();
            Checks.Assert(state.Rows("links").Length==2,"cancelled configuration revoked");
            await ConnectedClient("claude","Claude Code",".claude.json","settings.json");
            await ConnectedClient("cursor","Cursor","mcp.json","hooks.json");
            await ConnectedClient("hermes","Hermes Agent","config.yaml","plugins/coclon_{0}/__init__.py","plugins/coclon_{0}/connection.json","plugins/coclon_{0}/plugin.yaml");
            await ConnectedClient("dsh","DeepSeek Harness","cordis.patch.yml","coclon-{0}.json");
            var transfer=new DataObject();
            transfer.SetText("only a synthetic value");
            ExcludeFromHistory(transfer);
            Checks.Assert(transfer.GetDataPresent("ExcludeClipboardContentFromMonitorProcessing") &&
                transfer.GetDataPresent("CanUploadToCloudClipboard"),"connection copy excludes clipboard history and cloud sync without touching desktop clipboard");
            await ShowPage("pending");
            feedback.Visibility=Visibility.Collapsed;
            Inspect("记一笔",async s=>{
                await Checks.Shot(s,"09-compose");
                Checks.Press(Checks.Find<Button>(s,"commit"));
                await Checks.Until(()=>!s.Busy,"empty validation");
                Checks.Assert(s.Error.Visibility==Visibility.Visible,"inline empty validation");
                var box=Checks.Find<TextBox>(s,"edit-body");
                box.Text="我今天才意识到，给自己留一点空白也很重要。";
                await Task.Delay(450);
                await Checks.Shot(s,"compose-personal");
                Checks.PressControl(s,Key.Enter);
            });
            Checks.PressControl(this,Key.N);
            await Checks.Until(()=>feedback.Visibility==Visibility.Visible && OwnedWindows.Count==0,"D3 keyboard save");
            feedback.Visibility=Visibility.Collapsed;
            var list=await db.Call("list",new{status="active"});
            var v=list.Rows("items").Single();
            Checks.Assert(v.S("scope")=="private" && v.S("subtype")=="insight","save automatically recognized note");
            await ShowPage("judgment");
            await Checks.Shot(this,"05-narrative");
            PreviewAlert();await Checks.Shot(popup,"alert-example");popup.Close();
            Checks.Assert(second.S("id")!="","second client created");
            await Workflow();
            await DiscoveredSkillChecks();
            await ProviderTests();
            await ScaleCheck();
            await CheckAutomaticReview();
            await CheckRuleEdits();
            tray.ContextMenuStrip.Items[tray.ContextMenuStrip.Items.Count-1].PerformClick();
            Checks.Assert(exiting,"D10 exit from tray");
        }
    }
}
