using System;
using System.IO;
using System.Text;
using Map=System.Collections.Generic.Dictionary<string,object>;

namespace Coclon {
    sealed partial class Shell {
        static void CheckDocumentExport() {
            if(!Bundle.Isolated)throw new InvalidOperationException();
            var row=new Map {
                {"id","test-doc"},{"revision",45},{"status","active"},{"title","我的研究方法"},
                {"body","- 阅读原文\n- **保留例外** 📝"},{"when","撰写综述"},{"except","经典理论"},
                {"evidence","个人依据"},{"original","私人原话"},{"source",@"D:\private\notes.md"},
                {"group","内部标签"},{"projectId","private-project"},{"scenes",new[]{"内部场景"}},
                {"sources",new[]{new Map{{"text","不要导出"}}}},
                {"files",new[]{new Map{{"path","secret.md"},{"content","保密附件"}}}}
            };
            const string basic="# 我的研究方法\n\n- 阅读原文\n- **保留例外** 📝";
            var path=Path.Combine(Bundle.Home,"export.md");
            WriteMarkdown(path,DocumentMarkdown(row));
            Checks.Assert(File.ReadAllText(path)==basic+"\n\n**适用条件** 撰写综述\n\n**例外** 经典理论\n",
                "Markdown export contains only approved document fields");
            row["when"]="";
            Checks.Assert(DocumentMarkdown(row)==basic+"\n\n**例外** 经典理论\n",
                "exception alone stays attached to the rule without adding a heading");
            row["when"]=" ";row.Remove("except");
            WriteMarkdown(path,DocumentMarkdown(row));
            Checks.Assert(File.ReadAllText(path)==basic+"\n" && File.ReadAllBytes(path)[0]==(byte)'#',
                "Markdown skips empty fields and replaces a file as UTF-8 without BOM");
            bool failed=false;
            try {WriteMarkdown(path,"\ud800");} catch(EncoderFallbackException){failed=true;}
            Checks.Assert(failed && File.ReadAllText(path)==basic+"\n","failed export preserves the existing file");
            foreach(var state in new[]{"pending","archived",""}) {
                row["status"]=state;
                bool blocked=false;
                try {DocumentMarkdown(row);} catch(InvalidOperationException){blocked=true;}
                Checks.Assert(blocked,"Markdown export requires active status ("+state+")");
            }
        }
    }
}
