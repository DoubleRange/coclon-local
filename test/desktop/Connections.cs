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
        static async Task ConfirmRemoval(Window sheet,string caption="撤销连接") {
            var owner=new WindowInteropHelper(sheet).Handle;
            if(!Bundle.Isolated || owner==IntPtr.Zero || (caption=="撤销连接"?sheet.Title!="管理连接":caption!="开启全部提醒" && caption!="开启提醒"))throw new InvalidOperationException();
            const uint EnabledPopup=6, Owner=4, Click=0x00F5;
            var title=new StringBuilder(80);
            IntPtr ok=IntPtr.Zero;
            await Checks.Until(()=>{
                var box=GetWindow(owner,EnabledPopup);
                if(box==IntPtr.Zero || GetWindow(box,Owner)!=owner)return false;
                GetWindowText(box,title,title.Capacity);
                if(title.ToString()!=caption)return false;
                ok=GetDlgItem(box,1);
                return ok!=IntPtr.Zero;
            },"missing removal confirmation");
            if(!PostMessage(ok,Click,IntPtr.Zero,IntPtr.Zero))throw new Exception("could not confirm removal");
        }

        async Task CheckBulkContext() {
            if(!Bundle.Isolated)throw new InvalidOperationException();
            var original=state.Rows("links").Select(l=>l.S("id")).ToArray();
            var launch=Checks.Find<Button>(this,"enable-context");
            Inspect("开启上下文",async sheet=>{
                var apply=Checks.Find<Button>(sheet,"apply-context");
                var checks=Checks.Tree<CheckBox>(sheet).Where(c=>c.IsVisible).ToArray();
                Checks.Assert(checks.Length==3 && checks.All(c=>c.IsChecked==true) && InsideView(apply,sheet),
                    "context shows only detected clients with one review");
                await Checks.Shot(sheet,"context-grant");
                foreach(var check in checks)check.IsChecked=false;
                Checks.Assert(!apply.IsEnabled,"context disallows empty selection");
                sheet.Close();
            });
            Checks.Press(launch);
            Checks.Assert((await db.Call("state")).Rows("links").Length==3,"cancelled context creates no connections");
            Inspect("开启上下文",sheet=>{
                Checks.Find<CheckBox>(sheet,"context-dsh").IsChecked=false;
                Checks.Press(Checks.Find<Button>(sheet,"apply-context"));
                return Task.CompletedTask;
            });
            Checks.Press(launch);
            await Checks.Until(()=>state.Rows("links").Length==5,"context grants available");
            var readers=state.Rows("links").Where(l=>l.Yes("canRead")).ToArray();
            Checks.Assert(readers.Length==2 && readers.All(l=>l.S("client")!="dsh" && l.Yes("installed") &&
                !l.Yes("canPropose") && !l.Yes("discovery") && l.A("scenes").Length==0),"context only grants read for selected clients");
            foreach(var reader in readers)Checks.Find<Button>(this,"manage-"+reader.S("id"));
            foreach(var id in original)Checks.Find<Button>(this,"manage-"+id);
            feedback.Visibility=Visibility.Collapsed;
            await Checks.Shot(this,"context-paired");
            var shared=await db.Call("save",new{title="资料授权测试",body="排版时使用二级标题。",kind="judgment",
                subtype="preference",scope="agents",projectId=DefaultProject,confirmedReaders=new[]{readers[0].S("id")}});
            Inspect("编辑记录",async sheet=>{
                var option=Checks.Find<CheckBox>(sheet,"add-reader-"+readers[1].S("id"));
                Checks.Assert(option.IsVisible && option.IsChecked==false &&
                    AutomationProperties.GetName(option).Contains(readers[1].S("name")),"new reader named and initially excluded");
                option.IsChecked=true;
                await Checks.Shot(sheet,"context-add-reader");
                Checks.Press(Checks.Find<Button>(sheet,"commit"));
            });
            await Edit(shared,null);
            var revised=await db.Call("detail",new{id=shared.S("id")});
            Checks.Assert(revised.A("readers").Length==2,"owner can confirm another reader without unsharing");
            var restored=await db.Call("decide",new{id=shared.S("id"),revision=revised.N("revision"),action="undo"});
            Checks.Assert(restored.A("readers").Length==1,"undo restores previous readers");
            var archived=await db.Call("decide",new{id=shared.S("id"),revision=restored.N("revision"),action="archive"});
            await db.Call("decide",new{id=shared.S("id"),revision=archived.N("revision"),action="delete",confirm=true});
            feedback.Visibility=Visibility.Collapsed;
            Inspect("开启上下文",sheet=>{
                Checks.Assert(Checks.Tree<CheckBox>(sheet).Count(c=>c.IsVisible)==1 &&
                    Checks.Find<CheckBox>(sheet,"context-dsh").IsChecked==true,"context skips existing readers");
                sheet.Close();
                return Task.CompletedTask;
            });
            Checks.Press(Checks.Find<Button>(this,"enable-context"));
            foreach(var reader in readers){
                var id=reader.S("id");
                await db.Call("detachClient",new{id,confirm=true});
                await db.Call("revoke",new{id});
            }
            await Reload(true);
            Checks.Assert(state.Rows("links").Length==3 && state.Rows("links").All(l=>
                l.Yes("eventsOnly") && original.Contains(l.S("id"))),"context removal leaves reminders unchanged");
        }

        async Task ConnectedClient(string key,string label,params string[] files) {
            Checks.Assert(Bundle.Isolated,"temporary "+key+" profile");
            Inspect("连接 Agent",async setup=>{
                var clients=Checks.Find<ComboBox>(setup,"client");
                clients.SelectedItem=clients.Items.Cast<Choice>().Single(c=>c.Key==key);
                var hook=Checks.Find<CheckBox>(setup,"link-hook");
                var propose=Checks.Find<CheckBox>(setup,"link-propose");
                Checks.Assert(propose.IsChecked==false,key+" proposal tool requires opt-in");
                propose.IsChecked=true;
                var folder=Checks.Find<TextBox>(setup,"link-folder");
                Checks.Assert(hook.IsEnabled && hook.IsChecked!=true && !folder.IsVisible,key+" discovery starts off");
                hook.IsChecked=true;
                await Dispatcher.Yield(DispatcherPriority.ApplicationIdle);
                Checks.Assert(!folder.IsVisible && folder.Text=="",key+" optional directory stays folded");
                await Checks.Shot(setup,"connect-"+key);
                var grant=Checks.Find<Button>(setup,"grant");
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
            Checks.Assert(link.S("name")==label && link.Yes("installed") && link.Yes("allWorkspaces") && link.S("folder")=="" &&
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
