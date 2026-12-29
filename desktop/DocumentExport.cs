using System;
using System.IO;
using System.Text;
using System.Windows;
using Microsoft.Win32;
using Map=System.Collections.Generic.Dictionary<string,object>;

namespace Coclon {
    sealed partial class Shell {
        // Render the saved snapshot, never editor text or a serialized database row.
        static string DocumentMarkdown(Map row) {
            if(row.S("status")!="active" || row.Yes("stale") || row.S("id")=="" || row.N("revision")<1)
                throw new InvalidOperationException("请先确认并保存这份文档。");
            var text=new StringBuilder();
            text.Append("# ").Append(row.S("title").Replace('\r',' ').Replace('\n',' ')).Append("\n\n");
            text.Append(row.S("body"));
            foreach(var field in new[]{new Choice("when","适用条件"),new Choice("except","例外")}) {
                string value=row.S(field.Key);
                // A heading creates a separate retrieval unit in the website's
                // Markdown importer. Keep qualifications with a short rule.
                if(!String.IsNullOrWhiteSpace(value))
                    text.Append("\n\n**").Append(field.Name).Append("** ").Append(value);
            }
            if(text[text.Length-1]!='\n')text.Append('\n');
            return text.ToString();
        }

        static void WriteMarkdown(string path,string text) {
            if(!String.Equals(Path.GetExtension(path),".md",StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("请使用 .md 文件名。");
            // A failed write must leave an existing document untouched.
            var temp=Path.Combine(Path.GetDirectoryName(path),Path.GetRandomFileName());
            var stream=new FileStream(temp,FileMode.CreateNew,FileAccess.Write,FileShare.None);
            try {
                using(stream)
                using(var writer=new StreamWriter(stream,new UTF8Encoding(false,true)))writer.Write(text);
                if(File.Exists(path))File.Replace(temp,path,null);
                else File.Move(temp,path);
            } finally {if(File.Exists(temp))File.Delete(temp);}
        }

        static void ExportDocument(Window owner,Map row) {
            try {
                string markdown=DocumentMarkdown(row);
                var dialog=new SaveFileDialog {
                    Title="导出已保存的文档", FileName="可可龙文档.md", DefaultExt=".md",
                    Filter="Markdown 文档 (*.md)|*.md", AddExtension=true, OverwritePrompt=true,
                    RestoreDirectory=true, CheckPathExists=true
                };
                if(dialog.ShowDialog(owner)==true)WriteMarkdown(dialog.FileName,markdown);
            } catch(Exception ex){Warn(Entry.FailText(ex),owner);}
        }
    }
}
