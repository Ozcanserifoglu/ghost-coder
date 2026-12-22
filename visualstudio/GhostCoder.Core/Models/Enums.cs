namespace GhostCoder.Core.Models
{
    public enum StepKind
    {
        Type,
        DeleteCode,
        CreateFile,
        DeleteFile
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
