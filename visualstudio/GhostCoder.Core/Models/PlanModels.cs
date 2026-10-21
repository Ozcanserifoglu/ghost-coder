using System;
using System.Collections.Generic;
using Newtonsoft.Json;
using Newtonsoft.Json.Converters;

namespace GhostCoder.Core.Models
{
    public class PlanStep
    {
        [JsonProperty("kind")]
        [JsonConverter(typeof(StringEnumConverter))]
        public StepKind Kind { get; set; } = StepKind.Type;

        [JsonProperty("file")]
        public string? File { get; set; }

        [JsonProperty("title")]
        public string Title { get; set; } = string.Empty;

        [JsonProperty("explanation")]
        public string Explanation { get; set; } = string.Empty;

        [JsonProperty("anchor")]
        public string? Anchor { get; set; }

        [JsonProperty("code")]
        public string Code { get; set; } = string.Empty;

        [JsonIgnore]
        public bool Skipped { get; set; }

        [JsonIgnore]
        public Dictionary<int, int>? BracketPairs { get; set; }
    }

    public class Plan
    {
        [JsonProperty("task")]
        public string? Task { get; set; }

        [JsonProperty("summary")]
        public string Summary { get; set; } = string.Empty;

        [JsonProperty("project_root")]
        public string? ProjectRoot { get; set; }

        [JsonProperty("steps")]
        public List<PlanStep> Steps { get; set; } = new List<PlanStep>();
    }

    public class BracketHole
    {
        public int TypedAt { get; set; }
        public int TargetAt { get; set; }
        public int Close { get; set; }

        public BracketHole(int typedAt, int targetAt, int close)
        {
            TypedAt = typedAt;
            TargetAt = targetAt;
            Close = close;
        }
    }

    public class MatchResult
    {
        public bool Error { get; set; }
        public int ErrorAt { get; set; }
        public int TargetIndex { get; set; }
        public int HoleAt { get; set; }
        public int? HoleClose { get; set; }
        public List<BracketHole> Holes { get; set; } = new List<BracketHole>();
        public bool Done { get; set; }
        public string? Reason { get; set; }
    }

    public class TextRegion
    {
        public int Start { get; set; }
        public int End { get; set; }

        public TextRegion(int start, int end)
        {
            Start = start;
            End = end;
        }
    }

    public class LooseMatch
    {
        public int Start { get; set; }
        public int End { get; set; }

        public LooseMatch(int start, int end)
        {
            Start = start;
            End = end;
        }
    }

    public class SessionStats
    {
        public int Errors { get; set; }
        public int Skipped { get; set; }
        public DateTime StartedAt { get; set; } = DateTime.UtcNow;
    }
}
