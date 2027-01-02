(function () {
  function execCommandCopy(text) {
    const previousFocus = document.activeElement;
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '0';
    textarea.style.left = '0';
    textarea.style.width = '2em';
    textarea.style.height = '2em';
    textarea.style.padding = '0';
    textarea.style.border = 'none';
    textarea.style.outline = 'none';
    textarea.style.boxShadow = 'none';
    textarea.style.background = 'transparent';
    textarea.style.opacity = '0';
    textarea.style.fontSize = '16px';

    const container = document.querySelector('dialog[open]') || document.body;
    container.appendChild(textarea);

    let copied = false;
    try {
      textarea.focus({ preventScroll: true });
      textarea.select();
      textarea.setSelectionRange(0, text.length);
      copied = document.execCommand('copy');
    } catch (_) {
      copied = false;
    } finally {
      textarea.remove();
      if (previousFocus && typeof previousFocus.focus === 'function' && previousFocus.isConnected) {
        previousFocus.focus({ preventScroll: true });
      }
    }
    return copied;
  }

  window.copyToClipboard = async function copyToClipboard(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (_) {
        // Fall through to execCommand fallback (e.g. iframe Permissions-Policy or focus loss)
      }
    }
    return execCommandCopy(text);
  };

  window.copyShareLink = async function copyShareLink(button) {
    const copyPath = button?.dataset?.copyPath || '';
    const text = copyPath
      ? `${window.location.origin}${copyPath}`
      : button?.dataset?.copyText || '';
    const copiedMsg = button?.dataset?.copiedMsg || 'Copied!';
    if (!text) return;

    const ok = await window.copyToClipboard(text);
    if (ok) {
      alert(copiedMsg);
    } else {
      window.prompt(text, text);
    }
  };
})();
