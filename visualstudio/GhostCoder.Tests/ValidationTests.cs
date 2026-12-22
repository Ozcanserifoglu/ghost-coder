using System.Collections.Generic;
using System.IO;
using System.Threading.Tasks;
using Microsoft.VisualStudio.TestTools.UnitTesting;
using GhostCoder.Core.Models;
using GhostCoder.Core.Planning;
using GhostCoder.Core.Security;

namespace GhostCoder.Tests
{
    [TestClass]
    public class ValidationTests
    {
        [TestMethod]
        public void TestPathValidatorDirectoryTraversal()
        {
            string root = @"C:\MyProject";

            // Valid relative paths
            Assert.IsTrue(PathValidator.IsSafePath(root, "src/app.cs", out string resolved));
            Assert.AreEqual(@"c:\myproject\src\app.cs", resolved.ToLowerInvariant());

            Assert.IsTrue(PathValidator.IsSafePath(root, @"src\sub\test.cs", out resolved));
            Assert.AreEqual(@"c:\myproject\src\sub\test.cs", resolved.ToLowerInvariant());

            // Directory traversal attack attempts
            Assert.IsFalse(PathValidator.IsSafePath(root, "../outside.cs", out _));
            Assert.IsFalse(PathValidator.IsSafePath(root, @"..\..\windows\system32\calc.exe", out _));
            Assert.IsFalse(PathValidator.IsSafePath(root, @"C:\Windows\calc.exe", out _));
            Assert.IsFalse(PathValidator.IsSafePath(root, "src/../../outside.cs", out _));
        }

        [TestMethod]
        public async Task TestPlanValidatorVirtualExecution()
        {
            string root = @"C:\MyProject";
            var fileProvider = new MemoryFileProvider(new Dictionary<string, string?>
            {
                { @"C:\MyProject\src\app.js", "const x = 1;\nfunction run() {\n  return x;\n}\n" },
                { @"C:\MyProject\src\old.js", "module.exports = {};\n" }
            });

            // 1. Valid plan
            var plan = new Plan
            {
                ProjectRoot = root,
                Steps = new List<PlanStep>
                {
                    new PlanStep { Kind = StepKind.CreateFile, File = "src/new.js", Title = "Create new" },
                    new PlanStep { Kind = StepKind.Type, File = "src/new.js", Title = "Write new", Code = "export const y = 2;" },
                    new PlanStep { Kind = StepKind.DeleteCode, File = "src/app.js", Title = "Delete x", Code = "const x = 1;" },
                    new PlanStep { Kind = StepKind.Type, File = "src/app.js", Anchor = "function run() {", Title = "Type in app", Code = "  return 2;" },
                    new PlanStep { Kind = StepKind.DeleteFile, File = "src/old.js", Title = "Delete old" }
                }
            };

            var errors = await PlanValidator.ValidatePlanAsync(plan, root, null, fileProvider);
            Assert.AreEqual(0, errors.Count, string.Join("; ", errors));

            // 2. Invalid plan: Create file that already exists
            var invalidPlan1 = new Plan
            {
                ProjectRoot = root,
                Steps = new List<PlanStep>
                {
                    new PlanStep { Kind = StepKind.CreateFile, File = "src/app.js", Title = "Duplicate create" }
                }
            };
            errors = await PlanValidator.ValidatePlanAsync(invalidPlan1, root, null, fileProvider);
            Assert.AreEqual(1, errors.Count);
            StringAssert.Contains(errors[0], "already exists");

            // 3. Invalid plan: Delete code that doesn't exist
            var invalidPlan2 = new Plan
            {
                ProjectRoot = root,
                Steps = new List<PlanStep>
                {
                    new PlanStep { Kind = StepKind.DeleteCode, File = "src/app.js", Title = "Delete missing", Code = "non_existent_code_line();" }
                }
            };
            errors = await PlanValidator.ValidatePlanAsync(invalidPlan2, root, null, fileProvider);
            Assert.AreEqual(1, errors.Count);
            StringAssert.Contains(errors[0], "code to delete was not found");

            // 4. Invalid plan: Missing anchor line
            var invalidPlan3 = new Plan
            {
                ProjectRoot = root,
                Steps = new List<PlanStep>
                {
                    new PlanStep { Kind = StepKind.Type, File = "src/app.js", Anchor = "void MissingAnchor() {", Title = "Bad anchor", Code = "x();" }
                }
            };
            errors = await PlanValidator.ValidatePlanAsync(invalidPlan3, root, null, fileProvider);
            Assert.AreEqual(1, errors.Count);
            StringAssert.Contains(errors[0], "anchor line not found");

            // 5. Invalid plan: Directory traversal
            var invalidPlan4 = new Plan
            {
                ProjectRoot = root,
                Steps = new List<PlanStep>
                {
                    new PlanStep { Kind = StepKind.Type, File = "../../evil.cs", Title = "Traversal", Code = "evil();" }
                }
            };
            errors = await PlanValidator.ValidatePlanAsync(invalidPlan4, root, null, fileProvider);
            Assert.AreEqual(1, errors.Count);
            StringAssert.Contains(errors[0], "outside the project root");

            // 6. Generate plan: a "type" step may name a file that is still missing (the session asks for it first)
            var missing = new Plan { Steps = new List<PlanStep> { new PlanStep { Kind = StepKind.Type, File = "later.js", Title = "t", Code = "a();" } } };
            Assert.AreEqual(1, (await PlanValidator.ValidatePlanAsync(missing, root, null, fileProvider)).Count);
            Assert.AreEqual(0, (await PlanValidator.ValidatePlanAsync(missing, root, null, fileProvider, addMissing: true)).Count);
        }
    }
}
