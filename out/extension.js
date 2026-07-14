"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.activate = activate;
exports.deactivate = deactivate;
const vscode = require("vscode");
const path = require("path");
const fs = require("fs");
function activate(context) {
    context.subscriptions.push(vscode.commands.registerCommand("copilotPatch.apply", async () => {
        const input = (await vscode.env.clipboard.readText()).replace(/\r\n/g, "\n");
        if (!input.trim()) {
            vscode.window.showErrorMessage("Clipboard is empty.");
            return;
        }
        const patches = parsePatches(input);
        if (!patches.length) {
            vscode.window.showErrorMessage("No valid PATCH blocks found.");
            return;
        }
        const report = ["PATCH REPORT"];
        for (const patch of patches) {
            try {
                const doc = await resolveFile(patch);
                if (!doc)
                    throw new Error("File not found");
                const editor = await vscode.window.showTextDocument(doc, { preview: false });
                const text = doc.getText();
                const lines = text.split("\n");
                if (patch.type === "replace") {
                    const range = findFunctionRange(lines, patch.functionName);
                    if (!range) {
                        const suggestions = suggestFunctions(lines, patch.functionName);
                        throw new Error(`Function not found: ${patch.functionName}\nSuggestions:\n${suggestions.join("\n")}`);
                    }
                    const indent = getIndent(lines[range.start]);
                    const content = normalizeIndentation(patch.content, indent);
                    const vsRange = new vscode.Range(new vscode.Position(range.start, 0), new vscode.Position(range.end + 1, 0));
                    await editor.edit((eb) => eb.replace(vsRange, content + "\n"));
                    report.push(`SUCCESS REPLACE_FUNCTION ${patch.functionName}`);
                    report.push(`FILE: ${doc.fileName}`);
                }
                if (patch.type === "insertAfter") {
                    const range = findFunctionRange(lines, patch.afterFunction);
                    if (!range) {
                        const suggestions = suggestFunctions(lines, patch.afterFunction);
                        throw new Error(`Function not found: ${patch.afterFunction}\nSuggestions:\n${suggestions.join("\n")}`);
                    }
                    const insertLine = range.end + 1;
                    const indent = getIndent(lines[range.start]);
                    const content = normalizeIndentation(patch.content, indent);
                    const vsRange = new vscode.Range(new vscode.Position(insertLine, 0), new vscode.Position(insertLine, 0));
                    await editor.edit((eb) => eb.insert(new vscode.Position(insertLine, 0), "\n" + content.trim() + "\n\n"));
                    report.push(`SUCCESS INSERT_AFTER ${patch.afterFunction}`);
                    report.push(`FILE: ${doc.fileName}`);
                }
                await vscode.commands.executeCommand("editor.action.formatDocument");
            }
            catch (err) {
                report.push("FAILED");
                report.push(err.message);
            }
        }
        const finalReport = report.join("\n");
        await vscode.env.clipboard.writeText(finalReport);
        vscode.window.showInformationMessage("Patch applied. Report copied to clipboard.");
    }));
}
function deactivate() { }
function parsePatches(input) {
    const blocks = input.split(/PATCH/g).map((b) => b.trim());
    const result = [];
    for (const block of blocks) {
        if (!block || !block.includes("END_PATCH"))
            continue;
        const fileMatch = block.match(/FILE:\s*"([^"]+)"/);
        const file = fileMatch?.[1];
        if (block.includes("REPLACE_FUNCTION")) {
            const fn = block.match(/REPLACE_FUNCTION:\s*(\w+)/)?.[1];
            const content = block.match(/WITH:\n([\s\S]*?)END_PATCH/)?.[1];
            if (fn && content) {
                result.push({ type: "replace", file, functionName: fn, content });
            }
        }
        if (block.includes("INSERT_AFTER")) {
            const fn = block.match(/INSERT_AFTER:\s*(\w+)/)?.[1];
            const content = block.match(/CONTENT:\n([\s\S]*?)END_PATCH/)?.[1];
            if (fn && content) {
                result.push({ type: "insertAfter", file, afterFunction: fn, content });
            }
        }
    }
    return result;
}
async function resolveFile(patch) {
    const folders = vscode.workspace.workspaceFolders;
    if (!folders)
        return null;
    const fileName = patch.file ? path.basename(patch.file) : undefined;
    const candidates = [];
    for (const folder of folders) {
        const files = await vscode.workspace.findFiles(`**/${fileName || "*.py"}`);
        candidates.push(...files);
    }
    if (!candidates.length)
        return null;
    if (!fileName) {
        return vscode.workspace.openTextDocument(candidates[0]);
    }
    if (candidates.length === 1) {
        return vscode.workspace.openTextDocument(candidates[0]);
    }
    if ("functionName" in patch) {
        return resolveByFunction(candidates, patch.functionName);
    }
    if ("afterFunction" in patch) {
        return resolveByFunction(candidates, patch.afterFunction);
    }
    return null;
}
async function resolveByFunction(uris, fn) {
    const matches = [];
    for (const uri of uris) {
        const content = fs.readFileSync(uri.fsPath, "utf-8");
        if (content.includes(`def ${fn}(`))
            matches.push(uri);
    }
    if (matches.length === 1) {
        return vscode.workspace.openTextDocument(matches[0]);
    }
    if (matches.length > 1) {
        throw new Error(`Ambiguous function: ${fn}\nFound in:\n${matches
            .map((m) => m.fsPath)
            .join("\n")}`);
    }
    return null;
}
function findFunctionRange(lines, fn) {
    let start = -1;
    for (let i = 0; i < lines.length; i++) {
        if (lines[i].trim().startsWith(`def ${fn}(`)) {
            start = i;
            while (start > 0 && lines[start - 1].trim().startsWith("@")) {
                start--;
            }
            break;
        }
    }
    if (start === -1)
        return null;
    const baseIndent = getIndent(lines[start]);
    for (let i = start + 1; i < lines.length; i++) {
        const line = lines[i];
        if (line.trim().startsWith("def ") && getIndent(line) === baseIndent) {
            return { start, end: i - 1 };
        }
    }
    return { start, end: lines.length - 1 };
}
function suggestFunctions(lines, target) {
    const fns = lines
        .map((l) => l.trim())
        .filter((l) => l.startsWith("def "))
        .map((l) => l.split("def ")[1].split("(")[0]);
    return fns
        .map((f) => ({ f, d: levenshtein(f, target) }))
        .sort((a, b) => a.d - b.d)
        .slice(0, 3)
        .map((x) => x.f);
}
function normalizeIndentation(code, indent) {
    const lines = code.replace(/\r/g, "").split("\n");
    const minIndent = Math.min(...lines.filter((l) => l.trim()).map((l) => l.match(/^(\s*)/)[1].length));
    return lines
        .map((l) => l.trim() ? indent + l.slice(minIndent) : "")
        .join("\n")
        .trimEnd();
}
function getIndent(line) {
    return (line.match(/^(\s*)/) || [""])[0];
}
function levenshtein(a, b) {
    const dp = Array.from({ length: a.length + 1 }, () => Array(b.length + 1).fill(0));
    for (let i = 0; i <= a.length; i++)
        dp[i][0] = i;
    for (let j = 0; j <= b.length; j++)
        dp[0][j] = j;
    for (let i = 1; i <= a.length; i++) {
        for (let j = 1; j <= b.length; j++) {
            dp[i][j] =
                a[i - 1] === b[j - 1]
                    ? dp[i - 1][j - 1]
                    : Math.min(dp[i - 1][j - 1], dp[i][j - 1], dp[i - 1][j]) + 1;
        }
    }
    return dp[a.length][b.length];
}
//# sourceMappingURL=extension.js.map