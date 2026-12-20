using System;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows;
using System.Xml;
using Microsoft.Win32;
using Map=System.Collections.Generic.Dictionary<string,object>;

namespace Coclon {
    sealed partial class Shell {
        const int limit=2097152;
        static readonly UTF8Encoding Utf8=new UTF8Encoding(false,true);
        static bool IsTextFile(string file) {
            return new[]{".txt",".md",".markdown"}.Contains(Path.GetExtension(file),StringComparer.OrdinalIgnoreCase);
        }
        static void CheckFile(string file) {
            if(file.StartsWith(@"\\") || !Path.IsPathRooted(file) || Path.GetFullPath(file).Substring(3).Contains(':'))
                throw new InvalidDataException("请选择本机文件。");
            for(string current=Path.GetFullPath(file); !String.IsNullOrEmpty(current); current=Path.GetDirectoryName(current)) {
                if((File.GetAttributes(current)&FileAttributes.ReparsePoint)!=0)
                    throw new InvalidDataException("请直接选择原文件，无法导入链接或云端占位文件。");
            }
        }
        static string ReadTextFile(string file) {
            CheckFile(file);
            if(!IsTextFile(file))throw new InvalidDataException("请选择 UTF-8 编码的 Markdown 或纯文本。");
            using(var input=new FileStream(file,FileMode.Open,FileAccess.Read,FileShare.Read)){
                if(input.Length>limit)throw new InvalidDataException("文本大小不能超过 2 MB。");
                using(var sr=new StreamReader(input,Utf8,false)) {
                    try {
                        var text=sr.ReadToEnd();
                        if(text.Contains('\0'))throw new InvalidDataException("请选择 UTF-8 编码的文本。");
                        return text;
                    }catch(DecoderFallbackException){throw new InvalidDataException("请将文件另存为 UTF-8 编码后再导入。");}
                }
            }
        }
        static string ReadWordFile(string file) {
            // Read only the body XML. Never resolve external relationships,
            // launch Word, expand archives to disk or load embedded objects.
            CheckFile(file);
            string error="请使用未加密的 DOCX 文档，正文不超过 2 MB。";
            if(new FileInfo(file).Length>32*1024*1024)throw new InvalidDataException(error);
            try {
                using(var doc=ZipFile.OpenRead(file)) {
                    var main=doc.GetEntry("word/document.xml");
                    if(main==null || main.Length>12*1024*1024)throw new InvalidDataException(error);
                    var options=new XmlReaderSettings{DtdProcessing=DtdProcessing.Prohibit,XmlResolver=null,MaxCharactersInDocument=12*1024*1024};
                    using(var stream=main.Open())using(var xml=XmlReader.Create(stream,options)){
                        var text=new StringBuilder();
                        bool inText=false;
                        while(xml.Read()) {
                            if(xml.NodeType==XmlNodeType.Text && inText)text.Append(xml.Value);
                            if(xml.NodeType==XmlNodeType.EndElement && xml.LocalName=="p")text.AppendLine();
                            if(xml.NodeType==XmlNodeType.Element && xml.LocalName=="tab")text.Append('\t');
                            if(xml.NodeType==XmlNodeType.Element && xml.LocalName=="br")text.AppendLine();
                            if(xml.LocalName=="t")inText=xml.NodeType==XmlNodeType.Element && !xml.IsEmptyElement;
                            if(text.Length>limit)throw new InvalidDataException(error);
                        }
                        var result=text.ToString().Trim();
                        if(Utf8.GetByteCount(result)>limit)throw new InvalidDataException(error);
                        return result;
                    }
                }
            }catch(XmlException){throw new InvalidDataException(error);}
             catch(InvalidDataException){throw new InvalidDataException(error);}
        }

        static Map ReadMaterial(string path,string[] companions) {
            bool skill=String.Equals(Path.GetFileName(path),"SKILL.md",StringComparison.OrdinalIgnoreCase);
            bool word=String.Equals(Path.GetExtension(path),".docx",StringComparison.OrdinalIgnoreCase);
            string text=word?ReadWordFile(path):ReadTextFile(path);
            if(!skill)text=text.TrimStart('\uFEFF');
            if(String.IsNullOrWhiteSpace(text))throw new InvalidDataException("没有找到可供识别的正文。");
            string root=Path.GetDirectoryName(Path.GetFullPath(path)).TrimEnd('\\')+"\\";
            string title=Path.GetFileNameWithoutExtension(path);
            if(skill)title=new DirectoryInfo(root).Name;
            if(companions.Length>1024 || (!skill && companions.Length>0))throw new InvalidDataException("请检查所选技能附件。");
            int total=0;
            var files=companions.Select(file=>{
                var full=Path.GetFullPath(file);
                if(!full.StartsWith(root,StringComparison.OrdinalIgnoreCase) || String.Equals(full,path,StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("所有附件都须在 SKILL.md 所在的目录内，且不能重复选择主文件。");
                var content=ReadTextFile(full);
                total+=Utf8.GetByteCount(content);
                if(total>limit)throw new InvalidDataException("所选附件合计不能超过 2 MB。");
                return new Map{{"path",full.Substring(root.Length).Replace('\\','/')},{"content",content}};
            }).ToArray();
            // Extract just a scalar title from common front matter. Keep all
            // metadata and the original text, including mixed line endings.
            var header=Regex.Match(text.TrimStart('\uFEFF').Substring(0,Math.Min(16384,text.TrimStart('\uFEFF').Length)),
                @"\A---[ \t]*\r?\n(.*?)\r?\n---[ \t]*(?:\r?\n|$)",RegexOptions.Singleline,TimeSpan.FromSeconds(1));
            if(header.Success) {
                var found=Regex.Match(header.Groups[1].Value,skill?@"(?m)^name:[ \t]*([^\r\n]+)":@"(?m)^title:[ \t]*([^\r\n]+)");
                if(found.Success)title=found.Groups[1].Value.Trim().Trim('"','\'');
            }
            return new Map{{"title",Flat(title,160)},{"body",text},{"kind",skill?"skill":""},{"subtype",skill?"package":""},
                {"files",files},{"fileName",Path.GetFileName(path)},{"isWord",word},{"evidence",""}};
        }
        async Task<Map> ChooseMaterial(Window owner) {
            var choose=new OpenFileDialog{Title="选择资料",Filter="可识别的资料|*.md;*.markdown;*.txt;*.docx|Markdown 与技能|*.md;*.markdown|纯文本|*.txt|Word 正文|*.docx",
                CheckFileExists=true,Multiselect=false,DereferenceLinks=false,RestoreDirectory=true};
            if(choose.ShowDialog(owner)!=true)return null;
            var path=choose.FileName;
            var files=new string[0];
            if(String.Equals(Path.GetFileName(path),"SKILL.md",StringComparison.OrdinalIgnoreCase)){
                var answer=MessageBox.Show(owner,"需要为这项技能选择参考文件吗？\n\n仅导入你明确选择的文本，不执行任何脚本。","导入技能",MessageBoxButton.YesNoCancel,MessageBoxImage.Question,MessageBoxResult.No);
                if(answer==MessageBoxResult.Cancel)return null;
                if(answer==MessageBoxResult.Yes) {
                    var extras=new OpenFileDialog{Title="选择文本附件",Filter="Markdown 和纯文本|*.md;*.markdown;*.txt",CheckFileExists=true,Multiselect=true,
                        InitialDirectory=Path.GetDirectoryName(path),RestoreDirectory=true,DereferenceLinks=false};
                    if(extras.ShowDialog(owner)!=true)return null;
                    files=extras.FileNames;
                }
            }
            var result=await Task.Run(()=>ReadMaterial(path,files));
            await IdentifyMaterial(result);
            return result;
        }
        async Task IdentifyMaterial(Map material) {
            var proposal=await db.Call("classify",new{body=Excerpt(material.S("body"),2400)});
            if(material.S("kind")=="") {
                material["kind"]=proposal.S("kind");
                material["subtype"]=proposal.S("subtype");
            }
            material["scenes"]=proposal.A("scenes");
        }
    }
}
