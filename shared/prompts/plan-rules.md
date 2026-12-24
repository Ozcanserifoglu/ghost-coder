Every step has "kind", "file" (not for "run"), "title" and "explanation", plus kind-specific fields:
- {"kind": "type",        "file": ..., "anchor": null or "existing line", "code": "code the user types"}
- {"kind": "delete_code", "file": ..., "code": "existing code the user deletes, copied verbatim"}
- {"kind": "create_file", "file": "path/of/new/file"}   (the user creates an EMPTY file; its content comes in following "type" steps)
- {"kind": "delete_file", "file": "path/of/file"}
- {"kind": "run",         "code": "npm test"}   (the user runs this command in a terminal at the project root)

Fields:
- "file": {{file}}
- "title": very short step title (in {{language}}).
- "explanation": 1-3 sentences: what this step does and why; teach the concept (in {{language}}).

Rules:
- Order steps the way an experienced developer would actually work, not top-to-bottom. E.g. create and write a new module before importing it; imports first, then a skeleton/signature with its closing brace, then the body, then usages.
- "type" steps are small: 1-12 lines. Prefer more, smaller steps.
- To MODIFY existing code: a "delete_code" step for the old lines, immediately followed by a "type" step with "anchor": null in the same file. That code is typed exactly where the deleted code was.
- "delete_code": delete whole lines or whole blocks, never a fragment inside a line. Copy the lines verbatim from the current file content; choose text that is unique in the file. Keep deletions minimal: never delete and retype lines that stay the same.
- "anchor" decides where a "type" step goes:
  - null: if it is the first edit in that file, {{firstEdit}}; otherwise right after the previous step's code in that file (or where code was just deleted).
  - otherwise: copy one COMPLETE existing line exactly (from the file, or a line typed in an earlier step). The code is typed on a new line right after that line. Pick a unique line.
- Use "create_file" / "delete_file" only when the task really needs it. A "type" step must never target a file that does not exist yet and was not created by an earlier "create_file" step.
- Use "run" only for a command that builds or checks the result (tests, a build, the program itself), usually as the last step. One single-line command that ends by itself; never one that deletes or overwrites things, and never as a replacement for a create_file, delete_file or type step.
- "code" must be syntactically correct, follow the file's existing style, use ABSOLUTE indentation (include the leading spaces the line will have in the file), and must not repeat the anchor line.
- Do not put comments in "code" that merely restate the explanation.
