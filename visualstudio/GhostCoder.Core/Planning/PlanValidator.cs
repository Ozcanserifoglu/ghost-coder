using System;
using System.Collections.Generic;
using System.IO;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using GhostCoder.Core.Matcher;
using GhostCoder.Core.Models;
using GhostCoder.Core.Security;
using Newtonsoft.Json;

namespace GhostCoder.Core.Planning
{
    public static class PlanValidator
    {
        private static readonly Regex NotForATerminal = new Regex(
            @"[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]", RegexOptions.CultureInvariant);

        /// <summary>
        /// Whether a "run" step's command may be shown to the user for copying: one line, and nothing in it that a
        /// terminal would act on by itself or that shows differently from what it is (control and text direction characters).
        /// </summary>
        public static bool IsRunnable(string command) => command.Length <= 500 && !NotForATerminal.IsMatch(command);

        public static bool HasAnchor(string text, string anchor)
        {
            string want = CodeMatcher.StripWs(anchor);
            if (string.IsNullOrEmpty(want)) return true;

            string[] lines = text.Split('\n');
            foreach (string l in lines)
            {
                string s = CodeMatcher.StripWs(l);
                if (!string.IsNullOrEmpty(s) && s.Contains(want))
                {
                    return true;
                }
            }
            return false;
        }

        /// <param name="addMissing">A "type" step for a file that does not exist is fine: the session asks the user to create it first.</param>
        public static async Task<List<string>> ValidatePlanAsync(
            Plan plan,
            string? projectRoot,
            string? originFilePath,
            IFileProvider fileProvider,
            bool addMissing = false)
        {
            var errors = new List<string>();
            var virtualFiles = new Dictionary<string, string?>(StringComparer.OrdinalIgnoreCase);

            async Task<string?> GetVirtualContentAsync(string fullPath)
            {
                string normKey = PathValidator.Normalize(fullPath);
                if (!virtualFiles.ContainsKey(normKey))
                {
                    if (await fileProvider.FileExistsAsync(fullPath))
                    {
                        virtualFiles[normKey] = await fileProvider.ReadFileAsync(fullPath);
                    }
                    else
                    {
                        virtualFiles[normKey] = null;
                    }
                }
                return virtualFiles[normKey];
            }

            for (int i = 0; i < plan.Steps.Count; i++)
            {
                var step = plan.Steps[i];
                string stepLabel = $"Step {i + 1} ({step.Kind.ToWire()}{(string.IsNullOrEmpty(step.File) ? "" : $" {step.File}")})";

                if (step.Kind == StepKind.Run)
                {
                    if (!IsRunnable(step.Code)) errors.Add($"{stepLabel}: \"code\" must be one single-line command (at most 500 characters, no control characters).");
                    continue;
                }

                string? targetFullPath = null;

                if (string.IsNullOrEmpty(step.File))
                {
                    if (!string.IsNullOrEmpty(originFilePath))
                    {
                        targetFullPath = originFilePath;
                    }
                }
                else
                {
                    if (!string.IsNullOrEmpty(projectRoot))
                    {
                        if (PathValidator.IsSafePath(projectRoot!, step.File!, out string resolved))
                        {
                            targetFullPath = resolved;
                        }
                        else
                        {
                            errors.Add($"{stepLabel}: file path is outside the project root or invalid: {step.File}");
                            continue;
                        }
                    }
                    else if (Path.IsPathRooted(step.File))
                    {
                        targetFullPath = step.File;
                    }
                }

                if (string.IsNullOrEmpty(targetFullPath))
                {
                    errors.Add($"{stepLabel}: \"file\" is required (and project_root must be an absolute path).");
                    continue;
                }

                string target = targetFullPath!; // checked above (netstandard2.0's IsNullOrEmpty doesn't say so)
                string normKey = PathValidator.Normalize(target);
                string? text = await GetVirtualContentAsync(target);

                if (step.Kind == StepKind.CreateFile)
                {
                    if (text != null)
                    {
                        errors.Add($"{stepLabel}: file already exists. Use \"type\" steps to add to it instead of create_file.");
                    }
                    virtualFiles[normKey] = string.Empty;
                }
                else if (step.Kind == StepKind.DeleteFile)
                {
                    if (text == null)
                    {
                        errors.Add($"{stepLabel}: file does not exist.");
                    }
                    virtualFiles[normKey] = null;
                }
                else if (text == null && step.Kind == StepKind.Type && addMissing)
                {
                    virtualFiles[normKey] = step.Code;
                }
                else if (text == null)
                {
                    errors.Add($"{stepLabel}: file does not exist. Add a create_file step before it.");
                }
                else if (step.Kind == StepKind.DeleteCode)
                {
                    var found = CodeMatcher.FindLoose(text, step.Code, 0);
                    if (found == null)
                    {
                        string[] lines = step.Code.Split('\n');
                        string firstLine = string.Empty;
                        foreach (string l in lines)
                        {
                            if (!string.IsNullOrWhiteSpace(l))
                            {
                                firstLine = l.Trim();
                                break;
                            }
                        }
                        errors.Add($"{stepLabel}: code to delete was not found in the file (copy it verbatim from the current content). First line: {JsonConvert.ToString(firstLine)}");
                    }
                    else
                    {
                        string updated = text.Substring(0, found.Start) + text.Substring(found.End);
                        virtualFiles[normKey] = updated;
                    }
                }
                else if (step.Kind == StepKind.Type)
                {
                    string anchor = step.Anchor ?? string.Empty;
                    if (!string.IsNullOrWhiteSpace(anchor) && !HasAnchor(text, anchor))
                    {
                        errors.Add($"{stepLabel}: anchor line not found: {JsonConvert.ToString(anchor.Trim())}. Copy one complete existing line exactly, or use null.");
                    }
                    virtualFiles[normKey] = $"{text}\n{step.Code}";
                }
            }

            return errors;
        }
    }
}
