// SPDX-License-Identifier: MPL-2.0
import {test} from "node:test";
import assert from "node:assert/strict";
import {createPreviewSession} from "../src/preview-session.ts";
import type {DocumentAdapter} from "../src/types.ts";

const adapter = (): DocumentAdapter => ({
  inspect: () => ({available: true}), capture: () => ({source: ""}),
  prepare: async (_, source) => ({source}), commit: async (_, value) => value, dispose() {}
});

test("a stale handle cannot replace a retry for the same owner, snapshot and tab", () => {
  const selection = {owner: adapter(), snapshot: {source: "text"}, kind: "yaml-blocks"};
  const previews = createPreviewSession(() => selection);
  const stale = previews.start({...selection});
  const retry = previews.start({...selection});
  assert.ok(stale.signal.aborted);
  let disposed = 0;
  stale.publish("old", {dispose: () => {disposed++;}});
  assert.equal(stale.finish(), false);
  assert.equal(disposed, 1);
  assert.ok(previews.pending);
  retry.publish("current", {dispose: () => {disposed++;}});
  retry.finish();
  assert.ok(previews.displayed());
  assert.equal(previews.ready?.source, "current");
  const next = {source: "text"};
  previews.renew(selection.snapshot, next);
  selection.snapshot = next;
  assert.ok(previews.displayed());
  selection.owner = adapter();
  assert.equal(previews.displayed(), false);
  previews.reset();
  previews.reset();
  assert.equal(disposed, 2);
  assert.ok(retry.signal.aborted);
});
