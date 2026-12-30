using System;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Collections.Generic;
using System.Diagnostics;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using Microsoft.Win32;

class PakTrack {
    const string DefaultSteam = @"C:\Program Files (x86)\Steam";
    const string Tail = @"ReadyOrNot\Content\Paks";
    static string GetPath(string key, string name) {
        try { return Registry.GetValue(key,name,null) as string; }
        catch { return null; }
    }

    static IEnumerable<string> Libraries() {
        foreach (var steam in new [] {DefaultSteam,
            GetPath(@"HKEY_CURRENT_USER\Software\Valve\Steam","SteamPath"),
            GetPath(@"HKEY_LOCAL_MACHINE\SOFTWARE\WOW6432Node\Valve\Steam","InstallPath"),
            GetPath(@"HKEY_LOCAL_MACHINE\SOFTWARE\Valve\Steam","InstallPath")}) {
            if (String.IsNullOrEmpty(steam)) continue;
            yield return steam;
            foreach (string folder in new [] {"steamapps","config"}) {
                string text;
                try { text=File.ReadAllText(Path.Combine(steam,folder,"libraryfolders.vdf")); }
                catch { continue; }
                foreach (Match m in Regex.Matches(text,@"""(?:path|[0-9]+)""\s*""([A-Za-z]:[^""]+)""",RegexOptions.IgnoreCase))
                    yield return m.Groups[1].Value.Replace(@"\\",@"\");
            }
        }
        foreach (DriveInfo drive in DriveInfo.GetDrives()) {
            if (drive.DriveType!=DriveType.Fixed || !drive.IsReady) continue;
            foreach (var sub in new [] {"SteamLibrary","Steam",@"Games\Steam",@"Games\SteamLibrary",@"Program Files (x86)\Steam",@"Program Files\Steam",""})
                yield return Path.Combine(drive.Name,sub);
        }
    }

    static IEnumerable<string> Candidates(IEnumerable<string> libraries) {
        var seen=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var lib in libraries) {
            if (!seen.Add(lib)) continue;
            var apps=Path.Combine(lib,"steamapps");
            yield return Path.Combine(apps,"common","Ready Or Not",Tail);
            string manifest;
            try { manifest=File.ReadAllText(Path.Combine(apps,"appmanifest_1144200.acf")); }
            catch { continue; }
            var match=Regex.Match(manifest,@"""installdir""\s*""([^""/:\\]+)""", RegexOptions.IgnoreCase);
            if (match.Success && !match.Groups[1].Value.StartsWith("."))
                yield return Path.Combine(apps,"common",match.Groups[1].Value,Tail);
        }
    }

    static void Collect(DirectoryInfo dir,string prefix,List<object> list,ref int skipped) {
        FileInfo[] files;
        try { files=dir.GetFiles(); }
        catch (IOException) { skipped++; return; }
        catch (UnauthorizedAccessException) { skipped++; return; }
        foreach(var file in files) {
            if (!Regex.IsMatch(file.Name,@"\.(pak(\.disabled)?|sig)$",RegexOptions.IgnoreCase)) continue;
            try {
                list.Add(new {f=prefix+file.Name,name=file.Name,size=file.Length,lastModified=new DateTimeOffset(file.LastWriteTimeUtc).ToUnixTimeMilliseconds()});
            } catch (IOException) { skipped++; } catch (UnauthorizedAccessException) { skipped++; }
        }
        DirectoryInfo[] subs;
        try { subs=dir.GetDirectories(); }
        catch (IOException) { skipped++; return; }
        catch (UnauthorizedAccessException) { skipped++; return; }
        foreach(var sub in subs) {
            try {
                if ((sub.Attributes & FileAttributes.ReparsePoint)==0) Collect(sub,prefix+sub.Name+"/",list,ref skipped);
            } catch (IOException) { skipped++; } catch (UnauthorizedAccessException) { skipped++; }
        }
    }

    static string Scan(IEnumerable<string> libraries) {
        foreach (var root in Candidates(libraries)) {
            try {
                if (!Directory.Exists(root)) continue;
                var files=new List<object>();
                int skipped=0;
                Collect(new DirectoryInfo(root),"",files,ref skipped);
                if (files.Count==0 && skipped==0) continue;
                return new JavaScriptSerializer().Serialize(new {root,files,skipped});
            } catch (IOException) {} catch (UnauthorizedAccessException) {}
        }
        return "null";
    }

    static void Main(string[] args) {
        if (args.Length>0 && args[0]=="--scan") {
            Console.SetOut(new StreamWriter(Console.OpenStandardOutput(),new UTF8Encoding(false)){AutoFlush=true});
            Console.Write(Scan(args.Length>1 ? new[]{args[1]} : Libraries()));
            return;
        }
        try { Serve(args.Length>0 && args[0]=="--test"); }
        catch(Exception e) { if(args.Length>0) throw; System.Windows.Forms.MessageBox.Show(e.Message,"PakTrack"); }
    }

    static void Serve(bool test) {
        var probe=new TcpListener(IPAddress.Loopback,0);
        probe.Start();
        string origin="http://127.0.0.1:"+((IPEndPoint)probe.LocalEndpoint).Port;
        probe.Stop();
        string route="/"+Guid.NewGuid().ToString("N")+"/";
        using(var listener=new HttpListener()) {
            listener.Prefixes.Add(origin+"/");
            listener.Start();
            if(test) Console.WriteLine(origin+route);
            else Process.Start(new ProcessStartInfo(origin+route){UseShellExecute=true});
            while(true) {
                var task=listener.GetContextAsync();
                if(!task.Wait(TimeSpan.FromMinutes(10))) return;
                var context=task.Result;
                using(var response=context.Response) {
                    try {
                        var request=context.Request;
                        response.Headers["Cache-Control"]="no-store";
                        response.Headers["Referrer-Policy"]="no-referrer";
                        response.Headers["X-Frame-Options"]="DENY";
                        if(request.HttpMethod!="GET" || request.Url.Authority!=origin.Substring(7)) {response.StatusCode=403;continue;}
                        if(request.RawUrl==route) {
                            response.ContentType="text/html; charset=utf-8";
                            using(var s=typeof(PakTrack).Assembly.GetManifestResourceStream("PakTrack.html")) s.CopyTo(response.OutputStream);
                        } else if(request.RawUrl==route+"detect") {
                            response.ContentType="application/json";
                            var bytes=Encoding.UTF8.GetBytes(Scan(Libraries()));
                            response.OutputStream.Write(bytes,0,bytes.Length);
                        } else if(request.RawUrl==route+"alive") response.StatusCode=204;
                        else response.StatusCode=404;
                    } catch(HttpListenerException) {} catch(IOException) {}
                }
            }
        }
    }
}
