// Content and links are native MDX. Without JS every step remains readable.
export const UseCaseGuide = ({ id }) => {
  useEffect(() => {
    const root = document.getElementById(id);
    if (!root) return;
    // A task stays on this page. Its own step, choices and open help survive
    // switching tasks. Ordinary links are reserved for other destinations.
    const tabs = Array.from(root.querySelectorAll('[data-uc-tab]'));
    const panels = Array.from(root.querySelectorAll('[data-uc-panel]'));
    const showTask = panel => {
      if (!panel) return;
      for (const item of panels) item.classList.toggle('uc-inactive', item !== panel);
      for (const tab of tabs) {
        const selected = tab.getAttribute('aria-controls') === panel.id;
        tab.setAttribute('aria-selected', String(selected));
        tab.tabIndex = selected ? 0 : -1;
      }
    };
    const openTask = (tab, fromLink = false) => {
      const panel = panels.find(item => item.id === tab.getAttribute('aria-controls'));
      if (!panel) return;
      showTask(panel);
      const hash = '#' + panel.id;
      if (location.hash !== hash) history.pushState(history.state, '', hash);
      tab.focus({ preventScroll: true });
      if (fromLink && tab.getBoundingClientRect().top < 115) {
        tab.parentElement.scrollIntoView({ block: 'start' });
      }
    };
    const keydown = event => {
      const index = tabs.indexOf(event.target);
      if (index < 0 || event.altKey || event.ctrlKey || event.metaKey) return;
      const last = tabs.length - 1;
      const rtl = getComputedStyle(root).direction === 'rtl';
      const next = index === last ? 0 : index + 1;
      const previous = index === 0 ? last : index - 1;
      const moves = { ArrowRight: rtl ? previous : next, ArrowLeft: rtl ? next : previous, Home: 0, End: last };
      if (!Object.hasOwn(moves, event.key)) return;
      event.preventDefault();
      openTask(tabs[moves[event.key]]);
    };
    const taskOf = element => element.closest('[data-uc-panel]') || root;
    const steps = Array.from(root.querySelectorAll('[data-uc-step]'));
    const targetId = hash => {
      const id = hash.slice(1);
      try { return decodeURIComponent(id); } catch { return id; }
    };
    const stepAt = hash => steps.find(step => step.id === targetId(hash));
    const select = step => {
      const task = taskOf(step);
      for (const panel of task.querySelectorAll('[data-uc-step]')) panel.hidden = panel !== step;
      for (const link of task.querySelectorAll('[data-uc-to]')) {
        if (targetId(link.hash) === step.id) link.setAttribute('aria-current', 'step');
        else link.removeAttribute('aria-current');
      }
    };
    const reveal = (hash, fallback) => {
      const anchor = document.getElementById(targetId(hash));
      showTask(panels.find(panel => panel.contains(anchor)) || fallback);
      const step = anchor?.closest('[data-uc-step]');
      if (step && root.contains(step)) select(step);
    };
    const sync = () => reveal(location.hash, panels[0]);
    // Mint search can navigate within the current page without a hashchange.
    const followLink = event => {
      const link = event.target.closest('a[href]');
      if (!link || link.target === '_blank' || link.matches('[data-uc-to],[data-uc-task]') ||
          event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const url = new URL(link.href, location.href);
      if (url.origin === location.origin && url.pathname === location.pathname && url.hash) reveal(url.hash);
    };
    const choose = active => {
      const task = taskOf(active);
      for (const button of task.querySelectorAll('[data-uc-mode]')) {
        button.setAttribute('aria-pressed', String(button.dataset.ucMode === active.dataset.ucMode));
      }
      for (const variant of task.querySelectorAll('[data-uc-for]')) {
        variant.hidden = variant.dataset.ucFor !== active.dataset.ucMode;
      }
    };
    for (const task of panels.length ? panels : [root]) {
      const mode = task.querySelector('[data-uc-mode]');
      if (mode) choose(mode);
      const step = task.querySelector('[data-uc-step]');
      if (step) select(step);
    }
    const summaries = Array.from(root.querySelectorAll('.uc-summary'))
      .filter(button => button.nextElementSibling?.classList.contains('uc-answer'));
    const toggle = (button, open) => {
      button.setAttribute('aria-expanded', String(open));
      button.nextElementSibling.hidden = !open;
    };
    summaries.forEach((button, index) => {
      const answer = button.nextElementSibling;
      answer.id = id + '-answer-' + index;
      button.setAttribute('aria-controls', answer.id);
      toggle(button, false);
    });
    const click = async event => {
      const tab = event.target.closest('[data-uc-tab]');
      if (tab) {
        openTask(tab);
        return;
      }
      const jump = event.target.closest('a[data-uc-task]');
      if (jump && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
        const destination = tabs.find(item => '#' + item.getAttribute('aria-controls') === jump.hash);
        if (destination) {
          event.preventDefault();
          event.stopPropagation();
          openTask(destination, true);
          return;
        }
      }
      const mode = event.target.closest('[data-uc-mode]');
      if (mode) {
        choose(mode);
        return;
      }
      const summary = event.target.closest('.uc-summary');
      if (summary) {
        toggle(summary, summary.getAttribute('aria-expanded') !== 'true');
        return;
      }
      const link = event.target.closest('[data-uc-to]');
      if (link && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
        const panel = stepAt(link.hash);
        if (!panel) return;
        event.preventDefault();
        event.stopPropagation();
        // Make Back return to the step the reader actually left, even if
        // they entered through a task link or resumed after visiting a tab.
        const task = taskOf(panel);
        const current = task.querySelector('[data-uc-step]:not([hidden])');
        if (current && current !== panel && !stepAt(location.hash)) {
          history.replaceState(history.state, '', '#' + current.id);
        }
        select(panel);
        if (location.hash !== link.hash) history.pushState(history.state, '', link.hash);
        panel.focus({ preventScroll: true });
        const top = task.querySelector('.uc-steps');
        if (top && top.getBoundingClientRect().top < 115) top.scrollIntoView({ block: 'start' });
        return;
      }
      const copy = event.target.closest('[data-uc-copy]');
      if (!copy) return;
      const prompt = copy.closest('.uc-prompt');
      const quote = prompt?.querySelector('.uc-quote');
      const status = prompt?.querySelector('[role="status"]');
      if (!quote || !status) return;
      try {
        await window.navigator.clipboard.writeText(quote.textContent.trim());
        status.textContent = copy.dataset.done;
      } catch {
        const range = document.createRange();
        range.selectNodeContents(quote);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        // Some embedded readers support a user-initiated selection copy only.
        let copied = false;
        try { copied = document.execCommand('copy'); } catch { /* Leave the selection ready for manual copy. */ }
        if (copied) selection.removeAllRanges();
        status.textContent = copied ? copy.dataset.done : copy.dataset.manual;
      }
    };
    sync();
    root.setAttribute('data-uc-ready', '');
    root.addEventListener('click', click, true);
    root.addEventListener('keydown', keydown);
    if (panels.length) document.addEventListener('click', followLink, true);
    window.addEventListener('hashchange', sync);
    window.addEventListener('popstate', sync);
    return () => {
      root.removeEventListener('click', click, true);
      root.removeEventListener('keydown', keydown);
      document.removeEventListener('click', followLink, true);
      window.removeEventListener('hashchange', sync);
      window.removeEventListener('popstate', sync);
      root.removeAttribute('data-uc-ready');
      panels.forEach(panel => panel.classList.remove('uc-inactive'));
      root.querySelectorAll('[data-uc-for]').forEach(variant => { variant.hidden = false; });
      summaries.forEach(button => toggle(button, true));
      steps.forEach(step => { step.hidden = false; });
    };
  }, [id]);
  return null;
};
