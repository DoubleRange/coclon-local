using System;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Controls;

namespace Coclon {
    sealed partial class Shell {
        async Task CheckRecent(){
            if(!Bundle.Isolated)throw new InvalidOperationException();
            string folder=Path.Combine(Bundle.Home,"test-client","sessions","2023","03","04");
            Directory.CreateDirectory(folder);
            var file=Path.Combine(folder,"rollout-desktop.jsonl");
            var codec=new JavaScriptSerializer();
            File.WriteAllText(file,codec.Serialize(new{type="session_meta",payload=new{cwd=Bundle.Home,source="vscode"}})+"\n");
            await db.Call("localCodex",new{confirm=true});
            string input="把这两个方法放在一起比较。",answer="可以从耗时、成功率和可复现性三个方面比较。";
            File.AppendAllText(file,codec.Serialize(new{type="event_msg",timestamp=DateTime.UtcNow.ToString("o"),
                payload=new{type="user_message",message=input}})+"\n");
            var recent=await db.Call("recent");
            Checks.Assert(recent.S("input")==input && recent.S("reply")=="","unclassified message visible before reply");
            File.AppendAllText(file,codec.Serialize(new{type="event_msg",timestamp=DateTime.UtcNow.ToString("o"),
                payload=new{type="agent_message",phase="final_answer",message=answer}})+"\n");
            Inspect("上一条",async dialog=>{
                var text=Checks.Find<TextBox>(dialog,"recent-body");
                Checks.Assert(text.Text==answer,"latest final reply");
                Checks.Press(Checks.Find<Button>(dialog,"recent-user"));
                Checks.Assert(text.Text==input,"select only my message");
                await Checks.Shot(dialog,"recent-input");
                Checks.Press(Checks.Find<Button>(dialog,"recent-agent"));
                Inspect("核对内容",async edit=>{
                    Checks.Assert(Checks.Find<TextBox>(edit,"edit-body").Text==answer,"review selected reply only");
                    await Checks.Shot(edit,"recent-review");
                    edit.Close();
                });
                Checks.Press(Checks.Find<Button>(dialog,"recent-edit"));
            });
            await LastMessage();
            Checks.Assert((await db.Call("list",new{status="pending"})).N("count")==0,"preview does not propose or approve");
            await db.Call("clearRecent",new{id=recent.S("id")});
            Checks.Assert((await db.Call("recent")).S("input")=="","clear preview");
        }
    }
}
