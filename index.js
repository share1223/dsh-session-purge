/**
 * Host half of @local/session-purge.
 *
 * Registers one authenticated POST route on the GUI web server. The browser
 * half calls it from the sidebar Session context menu; the actual deletion is
 * performed by the Harness workspace registry (`workspaceRegistry
 * .deleteSession`), which removes the stored history of the Session and its
 * subagent/side descendants and clears every registry reference.
 *
 * In DSH 0.4.0-rc.1 `deleteSession` only removes stored history: live Session
 * objects stay attached to `ctx.sessions`, so `session/disposed` (and thus
 * `api-session/removed`) never fires and the sidebar keeps showing the deleted
 * conversation under Ungrouped. Before deleting we therefore detach any live
 * entries through their own framework detach capability.
 *
 * The route adds two guards of its own on top of the GUI's authentication:
 * only POST is accepted, and the body must carry `confirm: true` so a
 * stray request can never delete anything by itself.
 */

const ROUTE_PATH = '/local/session-purge/delete';
const MAX_BODY_BYTES = 4096;
/** Skip recently created Sessions during startup reconciliation to avoid creation races. */
const ORPHAN_MIN_AGE_MS = 10_000;

/** All live Session entries descended from `rootId` (children before parents). */
function liveDescendantEntries(ctx, rootId) {
  const sessions = ctx.get('sessions');
  if (!sessions || !(sessions.store instanceof Map)) return [];
  const byParent = new Map();
  for (const entry of sessions.store.values()) {
    const parent = entry.session?.header?.parentSession;
    if (parent === undefined) continue;
    const list = byParent.get(parent) ?? [];
    list.push(entry);
    byParent.set(parent, list);
  }
  const result = [];
  const seen = new Set([rootId]);
  const visit = (id) => {
    for (const entry of byParent.get(id) ?? []) {
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      result.push(entry);
      visit(entry.id);
    }
  };
  visit(rootId);
  return result;
}

/**
 * Detach a live Session entry through the same `entry.detach()` capability the
 * agent loop uses on disposal. That emits `session/disposed`, which drives
 * `api-session/removed` and every framework cleanup listener, and lets
 * `workspaceRegistry.forgetDeletedSessions` recognise the deletion.
 */
function detachEntry(ctx, entry) {
  if (!entry || typeof entry.detach !== 'function') return false;
  if (entry.announcement !== 'complete' || entry.appending) return false;
  // Never tear down the Session currently executing this deletion request.
  const initiator = ctx.get('agents')?.currentInitiator?.();
  if (initiator !== undefined && initiator.id === entry.id) return false;
  entry.detach();
  return true;
}

/** Release live work and detach the root and its live descendants before deleting. */
async function releaseLiveSessions(ctx, sessionId) {
  const sessions = ctx.get('sessions');
  const rootEntry = sessions && sessions.store instanceof Map ? sessions.store.get(sessionId) : undefined;
  const descendants = liveDescendantEntries(ctx, sessionId);
  const entries = [...descendants, ...(rootEntry === undefined ? [] : [rootEntry])];
  if (entries.length === 0) return;
  const sessionIds = entries.map(entry => entry.id);
  await ctx.parallel('workspace/session-stop', { sessionIds }).catch(() => undefined);
  for (const entry of entries) detachEntry(ctx, entry);
}

/** Whether all stored histories of the deletion set are gone. */
async function storageGone(ctx, sessionId) {
  const persistence = ctx.get('sessionPersistence');
  if (persistence === undefined || typeof persistence.stat !== 'function') return false;
  return (await persistence.stat(sessionId)) === undefined;
}

/**
 * Reconcile live Sessions whose stored history is already gone — leftovers
 * from a deletion performed before this fix existed. Only entries older than
 * ORPHAN_MIN_AGE_MS with no stored history are detached.
 */
function reconcileOrphanedLiveSessions(ctx) {
  ctx.inject(['sessionPersistence', 'sessions'], (readyCtx) => {
    void (async () => {
      const sessions = readyCtx.sessions;
      const persistence = readyCtx.sessionPersistence;
      if (!(sessions.store instanceof Map)) return;
      const cutoff = Date.now() - ORPHAN_MIN_AGE_MS;
      for (const entry of [...sessions.store.values()]) {
        const createdAt = entry.session?.header?.createdAt;
        if (typeof createdAt === 'number' && createdAt > cutoff) continue;
        if (entry.announcement !== 'complete' || entry.appending) continue;
        try {
          if (await persistence.stat(entry.id) !== undefined) continue;
        } catch {
          continue;
        }
        if (detachEntry(readyCtx, entry)) {
          readyCtx.emit('api-session/removed', entry.id);
        }
      }
    })();
  });
}

/** Collect and parse a small JSON body; resolves `null` when it is not usable. */
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('request body too large'), { code: 'PayloadTooLarge' }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (text === '') {
        resolve(null);
        return;
      }
      try {
        resolve(JSON.parse(text));
      } catch {
        resolve(null);
      }
    });
    req.on('error', reject);
  });
}

async function handle(ctx, req, res) {
  const respond = (status, payload) => {
    if (res.headersSent || res.writableEnded) return;
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify(payload));
  };
  const fail = (status, error, message, code) =>
    respond(status, code ? { ok: false, error, code, message } : { ok: false, error, message });

  try {
    if (req.method !== 'POST') {
      fail(405, 'MethodNotAllowed', 'POST only');
      return;
    }
    const body = await readJsonBody(req);
    if (body === null || typeof body !== 'object') {
      fail(400, 'InvalidBody', 'a JSON object is required');
      return;
    }
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
    if (sessionId === '' || sessionId.length > 200) {
      fail(400, 'InvalidSessionId', 'a non-empty sessionId is required');
      return;
    }
    if (body.confirm !== true) {
      fail(400, 'ConfirmationRequired', 'confirm: true is required');
      return;
    }
    await releaseLiveSessions(ctx, sessionId);
    let deleted;
    try {
      deleted = await ctx.workspaceRegistry.deleteSession(sessionId);
    } catch (error) {
      // If the stored history is gone, the deletion itself succeeded even when
      // the registry still reports a leftover reference; do not throw away a
      // permanent deletion because of a late registry warning.
      if (!(await storageGone(ctx, sessionId))) throw error;
      deleted = [sessionId];
    }
    // Cold Sessions that were never live emit no `session/disposed`, so ensure
    // the Client removes the row from its sidebar list as well.
    ctx.emit('api-session/removed', sessionId);
    respond(200, { ok: true, deleted: [...deleted] });
  } catch (error) {
    const name = (error && error.name) || 'Error';
    const code = (error && error.code) || '';
    if (code === 'PayloadTooLarge') {
      fail(413, name, error.message, code);
      return;
    }
    fail(500, name, (error && error.message) || String(error), code);
  }
}

export function apply(ctx) {
  reconcileOrphanedLiveSessions(ctx);
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: ROUTE_PATH,
        handler: (req, res) => {
          void handle(ctx, req, res);
        },
      }),
    'session-purge delete route',
  );
}

export const inject = ['webServer', 'workspaceRegistry'];
