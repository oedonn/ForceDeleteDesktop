using System;
using System.Diagnostics;
using System.IO;
using System.Threading;

internal static class Program
{
    private static int Main(string[] args)
    {
        if (args.Length == 0) return 2;
        string mode = args[0].ToLowerInvariant();
        if (mode == "file" && args.Length > 1)
        {
            using (var fs = new FileStream(args[1], FileMode.Open, FileAccess.ReadWrite, FileShare.None))
            {
                Console.WriteLine("LOCKED " + args[1]);
                Console.Out.Flush();
                Thread.Sleep(Timeout.Infinite);
            }
            return 0;
        }
        if (mode == "cwd" && args.Length > 1)
        {
            Directory.SetCurrentDirectory(args[1]);
            Console.WriteLine("CWD " + args[1]);
            Console.Out.Flush();
            Thread.Sleep(Timeout.Infinite);
            return 0;
        }
        if (mode == "sleep")
        {
            Console.WriteLine("SLEEP " + Process.GetCurrentProcess().Id);
            Console.Out.Flush();
            Thread.Sleep(Timeout.Infinite);
            return 0;
        }
        return 2;
    }
}
