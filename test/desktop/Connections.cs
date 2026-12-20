using System;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Interop;
using System.Windows.Threading;

namespace Coclon {
    sealed partial class Shell {
        [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr window,uint command);
        [DllImport("user32.dll")] static extern IntPtr GetDlgItem(IntPtr window,int id);
        [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr window,StringBuilder title,int max);
        [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern bool PostMessage(IntPtr window,uint message,IntPtr wParam,IntPtr lParam);

        // Target only this test sheet's own native confirmation. Never send desktop-wide input.
        static async Task ConfirmRemoval(Sheet sheet) {
            var owner=new WindowInteropHelper(sheet).Handle;
            if(!Bundle.Isolated || owner==IntPtr.Zero || sheet.Title!="管理连接")throw new InvalidOperationException();
            const uint EnabledPopup=6, Owner=4, Click=0x00F5;
            var title=new StringBuilder(80);
            IntPtr ok=IntPtr.Zero;
            await Checks.Until(()=>{
                var box=GetWindow(owner,EnabledPopup);
                if(box==IntPtr.Zero || GetWindow(box,Owner)!=owner)return false;
                GetWindowText(box,title,title.Capacity);
                if(title.ToString()!="撤销连接")return false;
                ok=GetDlgItem(box,1);
                return ok!=IntPtr.Zero;
            },"missing removal confirmation");
            if(!PostMessage(ok,Click,IntPtr.Zero,IntPtr.Zero))throw new Exception("could not confirm removal");
        }

        async Task ConnectedClient(string key,string label,params string[] files) {
            Checks.Assert(Bundle.Isolated,"temporary "+key+" profile");
            Inspect("连接 Agent",async setup=>{
                var clients=Checks.Find<ComboBox>(setup,"client");
                clients.SelectedItem=clients.Items.Cast<Choice>().Single(c=>c.Key==key);
                var hook=Checks.Find<CheckBox>(setup,"link-hook");
                var folder=Checks.Find<TextBox>(setup,"link-folder");
                Checks.Assert(hook.IsEnabled && hook.IsChecked!=true && !folder.IsVisible,key+" discovery starts off");
                hook.IsChecked=true;
                await Dispatcher.Yield(DispatcherPriority.ApplicationIdle);
                Checks.Assert(folder.IsVisible,key+" discovery needs a folder");
                await Checks.Shot(setup,"connect-"+key);
                var grant=Checks.Find<Button>(setup,"grant");
                Checks.Press(grant);
                await Checks.Until(()=>!setup.Busy,"missing folder validation");
                Checks.Assert(setup.Error.IsVisible && setup.IsVisible,key+" cannot continue without a folder");
                folder.Text=Bundle.Home;
                Checks.Assert(!setup.Error.IsVisible,key+" clears the folder warning when corrected");
                Inspect("接入 "+label,async config=>{
                    var apply=Checks.Find<Button>(config,"install-client");
                    Checks.Assert(InsideView(apply,config) && !Checks.Tree<TextBox>(config).Any(t=>t.IsVisible) &&
                        !Checks.Tree<Button>(config).Any(b=>b.IsVisible && AutomationProperties.GetName(b)=="复制配置"),
                        key+" install is visible and credentials are hidden");
                    await Checks.Shot(config,"setup-"+key);
                    Checks.Press(apply);
                });
                Checks.Press(grant);
            });
            await NewLink();
            feedback.Visibility=Visibility.Collapsed;
            var link=state.Rows("links").Single(l=>l.S("client")==key);
            var id=link.S("id");
            var root=Path.Combine(Bundle.Home,"test-"+key);
            if(key=="cursor")root=Path.Combine(root,".cursor");
            var paths=files.Select(f=>Path.Combine(root,String.Format(f,id.Substring(0,8)))).ToArray();
            Checks.Assert(link.S("name")==label && link.Yes("installed") && link.S("folder")==Bundle.Home &&
                link.Yes("canRead") && link.Yes("canPropose") && paths.All(File.Exists),key+" installed with discovery");
            Inspect("管理连接",async sheet=>{
                var remove=Checks.Find<Button>(sheet,"revoke");
                var cleanup=Checks.Tree<CheckBox>(sheet).Single(c=>c.IsVisible);
                Checks.Assert(cleanup.IsChecked==true && InsideView(remove,sheet) &&
                    Checks.Tree<TextBlock>(sheet).Any(t=>t.IsVisible && t.Text=="自动发现"),key+" management and cleanup option");
                await Checks.Shot(sheet,"manage-"+key);
                var confirmation=ConfirmRemoval(sheet);
                Checks.Press(remove);
                await confirmation;
            });
            await ManageLink(link);
            Checks.Assert(state.Rows("links").Length==2 && state.Rows("links").All(l=>l.S("id")!=id) &&
                !paths.Any(File.Exists),key+" removed only its own settings");
        }
    }
}
