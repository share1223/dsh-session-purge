window.__ModuleLoader__.load({
  id: '@local/session-purge',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useRef } = React;

    const DELETE_PATH = '/local/session-purge/delete';
    /** Ignore a confirmation click landing this soon after arming (a double-click). */
    const ARM_GUARD_MS = 450;
    /** Abort a hanging delete request; the row turns into an error instead of waiting forever. */
    const REQUEST_TIMEOUT_MS = 15000;

    /**
     * Map a Host refusal to a localized, actionable key by matching the error
     * name and code substrings, so either a class-name error
     * (WorkspaceUnknownSessionError) or a code-style one
     * (WORKSPACE_UNKNOWN_SESSION) resolves.
     */
    function resolveErrorKey(data) {
      const raw = `${(data && data.error) || ''} ${(data && data.code) || ''}`;
      if (/UnknownSession|UNKNOWN_SESSION|NOT_FOUND/.test(raw)) return 'err.unknown';
      if (/DeleteOrigin|ORIGIN|SUBAGENT|PARENT/.test(raw)) return 'err.origin';
      if (/DeleteUnsupported|UNSUPPORTED/.test(raw)) return 'err.unsupported';
      if (/ReleaseTimeout|RELEASE_TIMEOUT|TIMEOUT/.test(raw)) return 'err.timeout';
      if (/AlreadyOwned|ALREADY_OWNED|OWNED/.test(raw)) return 'err.owned';
      return null;
    }

    /** Metrics and colors copied from the host Menu primitive (Menu.module.css). */
    const CSS_TEXT = [
      '.dsp-purge-sep {',
      '  height: 0.5px; margin: 3px 8px;',
      '  background: var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.35));',
      '}',
      '.dsp-purge-item {',
      '  display: flex; align-items: center; gap: 6px; width: 100%;',
      '  min-height: var(--dsh-menu-row-height, 34px);',
      '  padding: 6px 8px; border: none; border-radius: var(--dsw-radius-md, 6px);',
      '  background: transparent; cursor: pointer; text-align: left;',
      '  font: inherit; font-size: 13px; line-height: 20px;',
      '  color: var(--dsw-alias-state-error-primary, #c2494b);',
      '}',
      '@media (hover: hover) {',
      '  .dsp-purge-item:hover:not(:disabled):not([aria-disabled=\'true\']) {',
      '    background: var(--dsw-alias-interactive-bg-hover-danger, rgba(194, 73, 75, 0.16));',
      '  }',
      '}',
      '.dsp-purge-item:focus-visible:not(:disabled) {',
      '  background: var(--dsw-alias-interactive-bg-hover-danger, rgba(194, 73, 75, 0.16));',
      '  outline: none;',
      '}',
      '.dsp-purge-item-armed { font-weight: 600; }',
      '.dsp-purge-item:disabled, .dsp-purge-item[aria-disabled=\'true\'] { opacity: 0.4; cursor: progress; }',
      '.dsp-purge-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
    ].join('\n');

    /**
     * One Session menu row. Phases: idle → armed (same menu, second click
     * confirms) → busy → success (dismiss) or error (stay open with reason).
     *
     * The row only renders while the menu is open, so closing it unmounts the
     * component and resets the armed/busy/error state; reopening starts from
     * idle. That unmount behavior is a host guarantee the slot contract states
     * ("Rows only render while the menu is open").
     */
    function PurgeItem({ sessionId, useMenuOpenState }, t) {
      const [, setMenuOpen] = useMenuOpenState();
      const [phase, setPhase] = useState('idle');
      const [detail, setDetail] = useState('');
      /** Date.now() when the row was armed; guards a double-click from skipping the confirm. */
      const armedAtRef = useRef(0);

      const run = async () => {
        setPhase('busy');
        setDetail('');
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS) : null;
        try {
          const response = await fetch(DELETE_PATH, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId, confirm: true }),
            signal: controller ? controller.signal : undefined,
          });
          if (response.status === 401 || response.status === 403) {
            setDetail(t('err.auth'));
            setPhase('error');
            return;
          }
          const data = await response.json().catch(() => null);
          if (response.ok && data && data.ok === true) {
            setMenuOpen(false);
            return;
          }
          const key = resolveErrorKey(data);
          setDetail(key ? t(key) : ((data && data.message) || t('err.generic')));
          setPhase('error');
        } catch {
          setDetail(t('err.network'));
          setPhase('error');
        } finally {
          if (timer !== null) clearTimeout(timer);
        }
      };

      const onClick = () => {
        if (phase === 'busy') return;
        if (phase === 'armed') {
          // A click this soon after arming is the tail of a double-click that
          // never saw the confirm label; hold the armed state instead.
          if (Date.now() - armedAtRef.current < ARM_GUARD_MS) return;
          void run();
          return;
        }
        armedAtRef.current = Date.now();
        setPhase('armed');
        setDetail('');
      };

      const label =
        phase === 'armed'
          ? t('confirm')
          : phase === 'busy'
            ? t('deleting')
            : phase === 'error'
              ? `${t('failed')}${detail ? `: ${detail}` : ''}`
              : t('delete');

      return h(
        React.Fragment,
        null,
        h('div', { className: 'dsp-purge-sep', role: 'separator' }),
        h(
          'button',
          {
            type: 'button',
            role: 'menuitem',
            className: phase === 'armed' ? 'dsp-purge-item dsp-purge-item-armed' : 'dsp-purge-item',
            disabled: phase === 'busy',
            title: phase === 'error' && detail ? `${t('failed')}: ${detail}` : t('title'),
            onClick,
          },
          h('span', { className: 'dsp-purge-label', 'aria-live': 'polite' }, label),
        ),
      );
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const zh = {
          delete: '永久删除',
          confirm: '再点一次确认删除',
          deleting: '正在删除…',
          failed: '删除失败',
          title: '确认后立即永久删除该会话及其全部子会话，存储历史一并移除，不可恢复',
          'err.auth': '登录已过期，请刷新页面后重试',
          'err.network': '请求超时或网络错误，请重试',
          'err.unknown': '会话不存在或已被删除',
          'err.origin': '子代理会话需先删除其创建会话',
          'err.unsupported': '当前会话存储不支持删除',
          'err.timeout': '会话仍在运行，未能及时停止',
          'err.owned': '会话被其他进程占用，暂时无法删除',
          'err.generic': '未知错误',
        };
        const en = {
          delete: 'Delete permanently',
          confirm: 'Click again to confirm',
          deleting: 'Deleting…',
          failed: 'Delete failed',
          title: 'Permanently deletes this session and all of its descendants now, removing stored history; cannot be undone',
          'err.auth': 'Sign-in expired; reload the page and try again',
          'err.network': 'Request timed out or network error; try again',
          'err.unknown': 'Session does not exist or is already gone',
          'err.origin': 'Delete the creator session before this subagent',
          'err.unsupported': 'The current session storage cannot delete',
          'err.timeout': 'Session still running; it did not stop in time',
          'err.owned': 'Session owned by another process; try again later',
          'err.generic': 'Unknown error',
        };

        // Inject the stylesheet once for the page's lifetime instead of one
        // <style> node per menu render; removed when the plugin unloads.
        ctx.effect(
          () => {
            const existing = document.getElementById('session-purge-styles');
            if (existing) return () => undefined;
            const style = document.createElement('style');
            style.id = 'session-purge-styles';
            style.textContent = CSS_TEXT;
            document.head.appendChild(style);
            return () => style.remove();
          },
          'session-purge stylesheet',
        );

        ctx.effect(
          () => ctx.locale.register('session-purge', { zh, en }),
          'session-purge locale dictionaries',
        );
        const t = ctx.locale.bind('session-purge');

        ctx.slots.inject('sidebar.workspaces.session.menu.item', () =>
          ctx.slots.register(
            { name: 'sidebar.workspaces.session.menu.item', id: 'session-purge', order: 500 },
            (props) => PurgeItem(props, t),
          ),
        );
      },
    };
  },
});
