// Runs inside the Seerr layer. Adds a floating "back to Jellyfin" button
// (Seerr has no native awareness of the app shell) and, on macOS with a
// transparent titlebar, pads the page so Seerr's own fixed header doesn't
// sit under the traffic lights.
(function() {
    var SVG_NS = 'http://www.w3.org/2000/svg';
    var isMac = navigator.platform.startsWith('Mac');
    var TITLE = 'Back to Jellyfin (' + (isMac ? 'Cmd' : 'Ctrl') + '+Shift+R)';

    function makeIcon() {
        var svg = document.createElementNS(SVG_NS, 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('width', '22');
        svg.setAttribute('height', '22');
        svg.setAttribute('aria-hidden', 'true');
        var path = document.createElementNS(SVG_NS, 'path');
        path.setAttribute('fill', 'currentColor');
        path.setAttribute('d', 'M8 5v14l11-7z');
        svg.appendChild(path);
        return svg;
    }

    function addFab() {
        var btn = document.createElement('button');
        btn.id = 'jmpBackToJellyfin';
        btn.title = TITLE;
        btn.setAttribute('aria-label', TITLE);
        btn.style.cssText =
            'position:fixed;right:24px;bottom:24px;width:48px;height:48px;' +
            'border-radius:50%;z-index:9999;' +
            'display:flex;align-items:center;justify-content:center;' +
            'background:#1f2937;color:#fff;' +
            'border:1px solid rgba(255,255,255,.15);' +
            'box-shadow:0 2px 8px rgba(0,0,0,.4);cursor:pointer;' +
            'transition:transform .15s ease,box-shadow .15s ease,border-color .15s ease;';
        btn.appendChild(makeIcon());
        btn.addEventListener('mouseenter', function() {
            btn.style.transform = 'translateY(-2px)';
            btn.style.boxShadow = '0 4px 16px rgba(170,92,195,.55)';
            btn.style.borderColor = '#aa5cc3';
        });
        btn.addEventListener('mouseleave', function() {
            btn.style.transform = '';
            btn.style.boxShadow = '0 2px 8px rgba(0,0,0,.4)';
            btn.style.borderColor = 'rgba(255,255,255,.15)';
        });
        btn.addEventListener('click', function() {
            if (window.jmpNative && window.jmpNative.seerrToggle) window.jmpNative.seerrToggle();
        });
        document.body.appendChild(btn);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', addFab);
    } else {
        addFab();
    }

    // Saved settings from native (injected as placeholder, replaced at load
    // time) — same mechanism + key native-shim.js uses for the mac titlebar
    // padding decision (see native-shim.js's DOMContentLoaded handler).
    var _savedSettings = JSON.parse('__SETTINGS_JSON__');

    var css = '';
    // macOS: offset Seerr's own fixed header so traffic lights don't overlap
    // it. Mirrors native-shim.js's --mac-titlebar-height mechanism/value and
    // uses the identical condition (transparentTitlebar defaults true).
    if (isMac && _savedSettings.transparentTitlebar !== false) {
        css += ':root { --mac-titlebar-height: 22px; }';
        css += '\nbody { padding-top: var(--mac-titlebar-height) !important; }';
    }
    // Windows/Linux CSD: csd.js (also injected into this layer) toggles
    // html.jmp-csd-inset and sets --jmp-csd-height when its own bar is
    // visible. Reuse both so Seerr's header clears it too.
    css += '\nhtml.jmp-csd-inset body { padding-top: var(--jmp-csd-height, 32px) !important; }';

    var style = document.createElement('style');
    style.textContent = css;
    var addStyle = function() { document.head.appendChild(style); };
    if (document.head) addStyle(); else document.addEventListener('DOMContentLoaded', addStyle);
})();
