import assert from "node:assert/strict";
import test from "node:test";
import ts from "typescript";
import { claimCanvasProjectEditorLease } from "@/features/canvas/sync/canvas-project-editor-lease";
import { sourceBehavior } from "@/test-utils/source-behavior";
import { workflowEditorLeaseKey } from "./workflow-editor-lease";

test("a cold editor cannot claim a user's lock before mounting with that user's key", () => {
    const source = new URL("./workflow-editor.tsx", import.meta.url);
    const render = (uid?: string) => {
        const session = { data: uid ? { user: { uid } } : undefined };
        const editor = sourceBehavior(source, { session, workflowId: "flow", WorkflowEditorContent: "editor" })
            .select(node => ts.isJsxSelfClosingElement(node) && node.tagName.getText() === "WorkflowEditorContent");
        const draftOwnerUID = sourceBehavior(source, editor.props).named("draftOwnerUID");
        const lease = sourceBehavior(source, {
            ...editor.props, draftOwnerUID, workflow: { data: { id: "flow" } },
            useWorkflowEditorLease: (owner: string | undefined, id: string) => owner && workflowEditorLeaseKey(owner, id),
        }).named("lease");
        return { key: editor.key, lease };
    };
    const pending = render();
    const first = render("first");
    const second = render("second");
    assert.equal(pending.lease, undefined);
    assert.notEqual(pending.key, first.key);
    assert.equal(first.lease, workflowEditorLeaseKey("first", "flow"));
    assert.deepEqual(render("first"), first);
    assert.notEqual(first.key, second.key);
    assert.equal(second.lease, workflowEditorLeaseKey("second", "flow"));
});

test("workflow lease keys isolate users and avoid delimiter collisions", () => {
    assert.notEqual(workflowEditorLeaseKey("owner-a", "w"), workflowEditorLeaseKey("owner-b", "w"));
    assert.notEqual(workflowEditorLeaseKey("a:b", "c"), workflowEditorLeaseKey("a", "b:c"));
});

test("workflow fallback uses Canvas exclusivity and expiry semantics", () => {
    const values = new Map<string, string>();
    const storage = { getItem: (key: string) => values.get(key) || null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
    const key = workflowEditorLeaseKey("owner", "workflow");
    assert.equal(claimCanvasProjectEditorLease(storage, key, "tab-a", 0, 60_000), true);
    assert.equal(claimCanvasProjectEditorLease(storage, key, "tab-b", 1, 60_000), false);
    assert.equal(claimCanvasProjectEditorLease(storage, key, "tab-b", 60_001, 60_000), true);
    assert.equal(claimCanvasProjectEditorLease(storage, key, "tab-a", 60_002, 60_000), false);
});
