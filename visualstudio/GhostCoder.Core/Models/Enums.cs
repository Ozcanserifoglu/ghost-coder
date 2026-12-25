namespace GhostCoder.Core.Models
{
    public enum StepKind
    {
        Type,
        DeleteCode,
        CreateFile,
        DeleteFile,
        /// <summary>A command (<see cref="PlanStep.Code"/>) the user runs in a terminal; it has no file.</summary>
        Run
    }

    public enum GhostMode
    {
        Line,
        Word,
        Off
    }

    public enum TabAcceptMode
    {
        Line,
        Word,
        Off
    }

    public enum BracketOrder
    {
        OutsideIn,
        Linear
    }

    public enum SessionState
    {
        Idle,
        InProgress,
        StoppedByUser,
        Finished
    }
}
