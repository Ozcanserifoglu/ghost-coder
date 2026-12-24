namespace GhostCoder.Core.Models
{
    /// <summary>
    /// The names used in plans, MCP replies and panel messages. They must match the VS Code extension
    /// ("delete_code", "stopped_by_user", ...), so never use the enum's ToString() for these.
    /// </summary>
    public static class WireNames
    {
        public static string ToWire(this StepKind kind) => kind switch
        {
            StepKind.DeleteCode => "delete_code",
            StepKind.CreateFile => "create_file",
            StepKind.DeleteFile => "delete_file",
            StepKind.Run => "run",
            _ => "type"
        };

        /// <summary>Exact, case-sensitive match like the VS Code extension; anything else is a "type" step.</summary>
        public static StepKind ParseStepKind(string? name) => name switch
        {
            "delete_code" => StepKind.DeleteCode,
            "create_file" => StepKind.CreateFile,
            "delete_file" => StepKind.DeleteFile,
            "run" => StepKind.Run,
            _ => StepKind.Type
        };

        public static string ToWire(this SessionState state) => state switch
        {
            SessionState.InProgress => "in_progress",
            SessionState.StoppedByUser => "stopped_by_user",
            SessionState.Finished => "finished",
            _ => "idle"
        };
    }
}
