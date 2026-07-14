"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.activate = activate;
exports.deactivate = deactivate;
const vscode = require("vscode");
const path = require("path");
const fs = require("fs");
function activate(context) {
    context.subscriptions.push(vscode.commands.registerCommand("copilotPatch.apply", async () => {
        const raw = await vscode.env.clipboard.readText();
        const input = raw
            .replace(/\r\n/g, "\n")
            .replace(/&gt;/g, ">")
            .replace(/<br\s*\/?>/gi, "\n");
        if (!input.trim())
            return;
        const { patches } = parsePatches(input);
        if (!patches.length)
            return;
        let lastEditor;
        let lastLine = 0;
        for (const patch of patches) {
            const doc = await resolveFile(patch);
            if (!doc)
                continue;
            const editor = await vscode.window.showTextDocument(doc, { preview: false });
            const lines = doc.getText().split("\n");
            if (patch.type === "replace") {
                const range = findFunctionRange(lines, patch.functionName);
                if (!range)
                    continue;
                const indent = getIndent(lines[range.start]);
                const content = normalizeIndentationLoose(patch.content, indent);
                await applyReplace(editor, range.start, range.end, content);
                lastEditor = editor;
                lastLine = range.start;
            }
            if (patch.type === "insertAfter") {
                const range = findFunctionRange(lines, patch.afterFunction);
                if (!range)
                    continue;
                const indent = getIndent(lines[range.start]);
                const content = normalizeIndentationLoose(patch.content, indent);
                const insertLine = range.end + 1;
                await applyInsertAfter(editor, insertLine, content);
                lastEditor = editor;
                lastLine = insertLine;
            }
            await vscode.commands.executeCommand("editor.action.formatDocument");
        }
        if (lastEditor) {
            const pos = new vscode.Position(lastLine + 2, 0);
            lastEditor.selection = new vscode.Selection(pos, pos);
            lastEditor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
        }
    }));
}
function deactivate() { }
function parsePatches(input) {
    const patches = [];
    const regex = /PATCH\s+([\s\S]*?)END_PATCH/g;
    const matches = [...input.matchAll(regex)];
    for (const match of matches) {
        const block = match[1].trim();
        const file = block.match(/FILE:\s*"([^"]+)"/i)?.[1];
        if (/REPLACE_FUNCTION:/i.test(block)) {
            const fn = block.match(/REPLACE_FUNCTION:\s*([^\s]+)/i)?.[1];
            const content = block.match(/WITH:\s*\n?([\s\S]*)/)?.[1];
            if (fn && content) {
                patches.push({
                    type: "replace",
                    file,
                    functionName: fn,
                    content: content.trim()
                });
            }
        }
        if (/INSERT_AFTER:/i.test(block)) {
            const fn = block.match(/INSERT_AFTER:\s*([^\s]+)/i)?.[1];
            const content = block.match(/CONTENT:\s*\n?([\s\S]*)/)?.[1];
            if (fn && content) {
                patches.push({
                    type: "insertAfter",
                    file,
                    afterFunction: fn,
                    content: content.trim()
                });
            }
        }
    }
    return { patches };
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
    if (candidates.length === 1) {
        return vscode.workspace.openTextDocument(candidates[0]);
    }
    const fn = patch.type === "replace" ? patch.functionName : patch.afterFunction;
    const matches = candidates.filter((uri) => fs.readFileSync(uri.fsPath, "utf-8").includes(`def ${fn}(`));
    if (matches.length === 1) {
        return vscode.workspace.openTextDocument(matches[0]);
    }
    return null;
}
function findFunctionRange(lines, fn) {
    let start = -1;
    for (let i = 0; i < lines.length; i++) {
        if (lines[i].trim().startsWith(`def ${fn}(`)) {
            start = i;
            while (start > 0 && lines[start - 1].trim().startsWith("@"))
                start--;
            break;
        }
    }
    if (start === -1)
        return null;
    const baseIndent = getIndent(lines[start]);
    for (let i = start + 1; i < lines.length; i++) {
        if (lines[i].trim().startsWith("def ") && getIndent(lines[i]) === baseIndent) {
            return { start, end: i - 1 };
        }
    }
    return { start, end: lines.length - 1 };
}
async function applyReplace(editor, start, end, content) {
    const doc = editor.document;
    const lines = doc.getText().split("\n");
    let before = start - 1;
    while (before >= 0 && lines[before].trim() === "")
        before--;
    let after = end + 1;
    while (after < lines.length && lines[after].trim() === "")
        after++;
    const newBlock = "\n\n" + content.replace(/\s+$/, "") + "\n\n";
    const range = new vscode.Range(new vscode.Position(before + 1, 0), new vscode.Position(after, 0));
    await editor.edit((eb) => eb.replace(range, newBlock));
}
async function applyInsertAfter(editor, insertLine, content) {
    const doc = editor.document;
    const lines = doc.getText().split("\n");
    let after = insertLine;
    while (after < lines.length && lines[after].trim() === "")
        after++;
    const newBlock = "\n\n" + content.replace(/\s+$/, "") + "\n\n";
    const range = new vscode.Range(new vscode.Position(insertLine, 0), new vscode.Position(after, 0));
    await editor.edit((eb) => eb.replace(range, newBlock));
}
function normalizeIndentationLoose(code, indent) {
    const raw = code.replace(/\r/g, "").split("\n");
    const baseIndent = Math.min(...raw
        .filter(l => l.trim())
        .map(l => (l.match(/^(\s*)/) || ["", ""])[1].length));
    const result = raw
        .map(line => {
        if (!line.trim())
            return "";
        const trimmed = line.slice(baseIndent);
        return indent + trimmed;
    })
        .join("\n");
    return result.replace(/\s+$/, "") + "\n";
}
function getIndent(line) {
    return (line.match(/^(\s*)/) || [""])[0];
}
//# sourceMappingURL=extension.js.map