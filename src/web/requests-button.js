// Requests (Seerr) toggle button, injected into jellyfin-web's header.
// The seerrUrl placeholder below is substituted by the native side at load
// time — first occurrence only, so it must appear exactly once in this file
// (empty when Seerr isn't configured); window._onSeerrUrlChanged keeps it
// live without a page reload (business_seerr.rs pushes it on settings save).
(function() {
    var seerrUrl = '__SEERR_URL__';

    var SVG_NS = 'http://www.w3.org/2000/svg';
    var isMac = navigator.platform.startsWith('Mac');
    var TITLE = 'Requests (' + (isMac ? 'Cmd' : 'Ctrl') + '+Shift+R)';

    function makeIcon() {
        var svg = document.createElementNS(SVG_NS, 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('width', '24');
        svg.setAttribute('height', '24');
        svg.setAttribute('aria-hidden', 'true');
        var path = document.createElementNS(SVG_NS, 'path');
        path.setAttribute('fill', 'currentColor');
        path.setAttribute('d', 'M2.01 21L23 12 2.01 3 2 10l15 2-15 2z');
        svg.appendChild(path);
        return svg;
    }

    function makeButton() {
        var btn = document.createElement('button');
        btn.id = 'jmpSeerrBtn';
        btn.setAttribute('is', 'paper-icon-button-light');
        btn.className = 'headerButton headerButtonRight paper-icon-button-light';
        btn.title = TITLE;
        btn.appendChild(makeIcon());
        btn.addEventListener('click', function() {
            if (window.jmpNative && window.jmpNative.seerrToggle) window.jmpNative.seerrToggle();
        });
        return btn;
    }

    function sync() {
        var headerRight = document.querySelector('.headerRight');
        if (!headerRight) return;
        var existing = document.getElementById('jmpSeerrBtn');
        if (!seerrUrl) {
            if (existing) existing.remove();
            return;
        }
        if (existing) {
            if (existing.parentElement === headerRight && headerRight.firstChild === existing) return;
            existing.remove();
        }
        headerRight.insertBefore(makeButton(), headerRight.firstChild);
    }

    window._onSeerrUrlChanged = function(u) {
        seerrUrl = u || '';
        sync();
    };

    // jellyfin-web tears down and rebuilds .headerRight on SPA navigation, so
    // sync() has to re-run on every DOM change. Debounced since navigation
    // triggers a burst of mutations.
    var debounceTimer = null;
    function debouncedSync() {
        if (debounceTimer) return;
        debounceTimer = setTimeout(function() {
            debounceTimer = null;
            sync();
        }, 50);
    }
    // This script runs at V8 context creation, before <body> exists — the
    // observer can only attach once there is a body to observe.
    var observing = false;
    function ensureObserver() {
        if (observing || !document.body) return;
        observing = true;
        new MutationObserver(debouncedSync).observe(document.body, { childList: true, subtree: true });
    }

    // Initial boot retry until jellyfin-web's SPA has rendered the header.
    var attempts = 0;
    (function bootRetry() {
        ensureObserver();
        if (document.querySelector('.headerRight')) {
            sync();
            return;
        }
        if (attempts++ > 600) return; // ~60s at 100ms
        setTimeout(bootRetry, 100);
    })();
})();
