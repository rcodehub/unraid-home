/*
 * UI SDK (test branch): registers the components the page uses, from the vendored browser build in
 * vendor/ui-sdk/web. A module script, so it runs after the page's classic scripts; they wait for it with
 * uiReady() (app.js) before driving an element from code.
 */
import '../vendor/ui-sdk/web/dialog.js';
import '../vendor/ui-sdk/web/tabs.js';
import '../vendor/ui-sdk/web/segmented-control.js';
import '../vendor/ui-sdk/web/switch.js';
import { toast } from '../vendor/ui-sdk/web/toast.js';

// The page's toast() (app.js) hands its messages to the SDK's queue once this has loaded.
window.uiToast = (message, opts = {}) => toast(String(message), opts);
document.documentElement.dataset.uiSdk = 'ready';
window.dispatchEvent(new Event('ui-sdk-ready'));
