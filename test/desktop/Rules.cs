using System;
using System.Linq;
using System.Threading.Tasks;
using System.Windows.Controls;
using Map=System.Collections.Generic.Dictionary<string,object>;

namespace Coclon {
    sealed partial class Shell {
        async Task CheckRuleEdits(){
            if(!Bundle.Isolated)throw new InvalidOperationException();
            await ShowPage("pending");
            var link=await db.Call("connect",new{name="Codex",projectId=DefaultProject,canPropose=true,folder=Bundle.Home});
            long since=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()-1;
            await db.Call("judgeMode",new{since});
            Func<string,string,Task<Map>> review=async (text,operation)=>{
                await Fire(link,"UserPromptSubmit",text);
                var input=await db.Call("decisionInput",new{since});
                Checks.Assert(input.S("body")==text,"rule evidence includes qualifying clauses");
                string id=input.S("id");
                var keep=new {type="choice",choice="keep",confidence=0.93,probabilities=new{keep=0.96,skip=0.02,uncertain=0.02}};
                await db.Call("decisionResult",new{id,result=new{model="decision-model",answers=new{retain=keep}}});
                var result=new{title="文献发表年份",subtype="preference",scenes=new[]{"论文检索"},operation};
                return await db.Call("finishOrganization",new{id,result});
            };
            string original="以后检索论文只看近五年，此外，经典理论文章不受年份限制。";
            string changed="我改主意了，以后检索论文不再限制年份。";
            var initial=await review(original,"new");
            string key=initial.S("id");
            await db.Call("decide",new{id=key,revision=1,action="approve",scope="private"});
            var proposal=await review(changed,"replace");
            await Reload();
            Inspect("确认修改",async sheet=>{
                EditorCheck(sheet);
                Checks.Assert(Checks.Find<TextBox>(sheet,"revision-before").Text==original &&
                    Checks.Find<TextBox>(sheet,"edit-body").Text==changed,"rule comparison shows both exact quotes");
                await Checks.Shot(sheet,"rule-replace");
                Checks.Press(Checks.Find<Button>(sheet,"commit"));
            });
            await OpenRecord(proposal.S("id"));
            var current=await db.Call("detail",new{id=key});
            Checks.Assert(current.S("scope")=="private" && current.S("body")==changed,"reviewed update preserves private visibility");
            await Decision(current,"undo");
            Checks.Assert((await db.Call("detail",new{id=key})).S("body")==original,"rule undo restores the previous quote");
            string exception="另一个条件，检索时标明每篇论文的发表年份。";
            var supplement=await review(exception,"extend");
            await Reload();
            Inspect("确认修改",async sheet=>{
                EditorCheck(sheet);
                Checks.Assert(Checks.Find<TextBox>(sheet,"revision-quote").Text==exception &&
                    Checks.Find<TextBox>(sheet,"edit-body").Text.Replace("\r\n","\n")==original+"\n"+exception,
                    "new condition keeps the existing rule and displays the incoming quote");
                await Checks.Shot(sheet,"rule-extend");
                Checks.Press(Checks.Named(sheet,"稍后"));
            });
            await OpenRecord(supplement.S("id"));
            await db.Call("judgeMode",new{since,documents=true});
            string incoming="以后检索论文只看近三年，其他条件照旧。";
            string next="检索论文时优先考虑近三年的研究。经典理论文章仍然不限年份。";
            await Fire(link,"UserPromptSubmit",incoming);
            var selected=await db.Call("decisionInput",new{since});
            string job=selected.S("id");
            var keepDoc=new {type="choice",choice="keep",confidence=0.93,probabilities=new{keep=0.96,skip=0.02,uncertain=0.02}};
            await db.Call("decisionResult",new{id=job,result=new{model="decision-model",answers=new{retain=keepDoc}}});
            var tags=new{title="文献发表年份",subtype="preference",scenes=new[]{"论文检索"},operation="replace"};
            var prior=await db.Call("documentContext",new{id=job,result=tags});
            Checks.Assert(prior.Count==1 && prior.S("body")==original,"only the selected current body reaches the organizer");
            var merged=await db.Call("finishOrganization",new{id=job,result=tags,document=new{action="update",body=next}});
            await Reload();
            Inspect("确认修改",async sheet=>{
                EditorCheck(sheet);
                Checks.Assert(Checks.Find<TextBox>(sheet,"revision-quote").Text==incoming &&
                    Checks.Find<TextBox>(sheet,"edit-body").Text==next && Checks.Find<Button>(sheet,"document-separate").IsVisible,"document has independent quotation and editable review");
                await Checks.Shot(sheet,"document-update");
                Checks.Press(Checks.Find<Button>(sheet,"commit"));
            });
            await OpenRecord(merged.S("id"));
            var updated=await db.Call("detail",new{id=key});
            Checks.Assert(updated.Rows("sources").Length==2 && updated.S("body")==next,"approved document keeps two private inputs");
            Inspect("编辑记录",async sheet=>{
                EditorCheck(sheet);
                await Checks.Shot(sheet,"document-saved");
                Inspect("原始材料",async list=>{await Checks.Shot(list,"document-sources");list.Close();});
                Checks.Press(Checks.Find<Button>(sheet,"document-sources"));
                sheet.Close();
            });
            await OpenRecord(key);
            await db.Call("judgeMode",new{since=0});
            foreach(bool optIn in new[]{false,true}){
                string quote=optIn?"原话中有一个很重要的条件。":"仅仅用于核对的原话。";
                string title=optIn?"保留原文的摘录":"仅保存整理结果的摘录";
                var draft=await db.Call("recentDraft",new{body=quote,reply=false,
                    result=new{title,body="简短摘录。",subtype="note",scenes=new string[0]}});
                Inspect("核对内容",async sheet=>{
                    EditorCheck(sheet);
                    var check=Checks.Find<CheckBox>(sheet,"save-original");
                    Checks.Assert(check.IsChecked==false && check.IsVisible,"original text storage is opt-in");
                    check.IsChecked=optIn;
                    if(optIn)await Checks.Shot(sheet,"recent-original");
                    Checks.Press(Checks.Find<Button>(sheet,"commit"));
                });
                await Edit(draft,null);
                var row=(await db.Call("list",new{status="active",query=title})).Rows("items").Single();
                var entry=await db.Call("detail",new{id=row.S("id")});
                Checks.Assert(entry.S("evidence")== (optIn?quote:"") && entry.S("body")=="简短摘录。","only the chosen text saved as private evidence");
            }
        }
    }
}
