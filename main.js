const { app, BrowserWindow, BrowserView, globalShortcut, ipcMain, dialog, screen, shell, session, nativeTheme } = require('electron');
app.disableHardwareAcceleration();
const { fork } = require('child_process');
const REAL_CHROME_UA =
  `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`;
const STABLE_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const translations = require('./translations.js');
const { autoUpdater } = require('electron-updater');
const AutoLaunch = require('auto-launch');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { clipboard, nativeImage } = require('electron');
const https = require('https'); // לביצוע בקשת API ל-GitHub
const Store = require('electron-store');
const os = require('os');
const crypto = require('crypto');
const fetch = require('node-fetch');
let confirmWin = null;
let isQuitting = false;
let updateWin = null;
let downloadWin = null;
let notificationWin = null;
let personalMessageWin = null;
let lastFetchedMessageId = null;
let lastFocusedWindow = null;
const execPath = process.execPath;
// Allow third-party/partitioned cookies used by Perplexity Sign-In
app.commandLine.appendSwitch('enable-features', 'ThirdPartyStoragePartitioning');

const SESSION_PARTITION = 'persist:perplexity-session';

const isMac = process.platform === 'darwin';
const launcherPath = isMac
  ? path.resolve(execPath, '..', '..', '..')
  : execPath;

const autoLauncher = new AutoLaunch({
  name: 'PerplexityApp',
  path: launcherPath,
  isHidden: true,    // על macOS מוסיף את האפליקציה ל־Login Items בנסתר
});
let isUserTogglingHide = false;
function forceOnTop(win) {
  if (!win || win.isDestroyed()) return;

  // שמור את מצב alwaysOnTop לפי ההגדרה שלך
  const shouldBeOnTop = !!settings.alwaysOnTop;

  // ב-Windows מספיק true; ב-macOS אפשר לשלב וורקספייסים
  if (process.platform === 'darwin') {
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  }

  // העלה לראש, הצג ותן פוקוס גם ל-BrowserView
  win.setAlwaysOnTop(shouldBeOnTop /*, 'screen-saver' */);
  win.show();
  if (typeof win.moveTop === 'function') win.moveTop();
  win.focus();

  const view = win.getBrowserView();
  if (view && !view.webContents.isDestroyed()) {
    view.webContents.focus();
  }
}


// ================================================================= //
// Settings Management
// ================================================================= //
const settingsPath = path.join(app.getPath('userData'), 'settings.json');
let settingsWin = null;
const defaultSettings = {
  onboardingShown: false,
  defaultMode: 'perplexity',
  autoStart: false,
  alwaysOnTop: true,
  lastShownNotificationId: null,
  lastMessageData: null,
  autoCheckNotifications: true,
  enableCanvasResizing: true,
  shortcutsGlobal: true,
  showChatTitle: true,
  language: 'en',
  showCloseButton: false,
  showExportButton: false,
  draggableButtonsEnabled: true,
  buttonOrder: [],
  restoreWindows: false,
  savedWindows: [],
  shortcuts: {
    showHide: isMac ? 'Command+G' : 'Alt+G', // ← דוגמה לתיקון
    quit: isMac ? 'Command+Q' : 'Control+W',
    showInstructions: isMac ? 'Command+I' : 'Alt+I',
    screenshot: isMac ? 'Command+Alt+S' : 'Control+Alt+S', // אין מקביל מדויק ב-Mac, עדיף להשאיר ל-Mac
    newChatPro: isMac ? 'Command+P' : 'Alt+P',
    newChatFlash: isMac ? 'Command+F' : 'Alt+F',
    newWindow: isMac ? 'Command+N' : 'Alt+N',
    search: isMac ? 'Command+S' : 'Alt+S',
    refresh: isMac ? 'Command+R' : 'Alt+R',
     findInPage: isMac ? 'Command+F' : 'Control+F', 
    closeWindow: isMac ? 'Command+W' : 'Alt+Q'
  },
lastUpdateCheck: 0,
microphoneGranted: null,
  theme: 'system'
};
function scheduleDailyUpdateCheck() {
  const checkForUpdates = async () => {
    console.log('Checking for updates...');
    try {
      await autoUpdater.checkForUpdates();
    } catch (error) {
      console.error('Background update check failed. This is not critical and will be ignored:', error.message);
    }
  };

  // בדיקה מיד עם ההפעלה
  checkForUpdates();
  
  // בדיקה חוזרת כל חצי שעה
  setInterval(checkForUpdates, 30 * 60 * 1000); // 30 דקות במילישניות
}

function reloadFocusedView() {
    const focusedWindow = BrowserWindow.getFocusedWindow();
    if (focusedWindow && !focusedWindow.isDestroyed()) {
        const view = focusedWindow.getBrowserView();
        if (view && view.webContents && !view.webContents.isDestroyed()) {
            console.log(`Reloading view for window ID: ${focusedWindow.id}`);
            view.webContents.reload();
        }
    }
}
function createNewChatWithModel(modelType) {
  // Get the currently active window and view
  const focusedWindow = BrowserWindow.getFocusedWindow();
  if (!focusedWindow) return;
  const targetView = focusedWindow.getBrowserView();
  if (!targetView) return;

  if (!focusedWindow.isVisible()) focusedWindow.show();
  if (focusedWindow.isMinimized()) focusedWindow.restore();
  focusedWindow.focus();

  const script = `
    (async function() {
      console.log('--- PerplexityDesk: Starting new thread script ---');
      
      // For Perplexity, simply reload to start a new thread
      window.location.href = 'https://www.perplexity.ai/';
      
      console.log('--- PerplexityDesk: Script finished ---');
    })();
  `;

  targetView.webContents.executeJavaScript(script).catch(console.error);
}

function triggerSearch() {
  const focusedWindow = BrowserWindow.getFocusedWindow();
  if (!focusedWindow) return;
  const targetView = focusedWindow.getBrowserView();
  if (!targetView) return;

  if (!focusedWindow.isVisible()) focusedWindow.show();
  if (focusedWindow.isMinimized()) focusedWindow.restore();
  focusedWindow.focus();

  const script = `
    (async function() {
      console.log('--- PerplexityDesk: Triggering Search ---');

      // Helper function to wait for an element to be ready
      const waitForElement = (selector, timeout = 3000) => {
        console.log(\`Waiting for element: \${selector}\`);
        return new Promise((resolve, reject) => {
          let timeoutHandle = null;
          const interval = setInterval(() => {
            const element = document.querySelector(selector);
            if (element) {
              if (timeoutHandle) clearTimeout(timeoutHandle);
              clearInterval(interval);
              console.log(\`Found element: \${selector}\`);
              resolve(element);
            }
          }, 100);
          timeoutHandle = setTimeout(() => {
            clearInterval(interval);
            console.error(\`PerplexityDesk Error: Timeout waiting for \${selector}\`);
            reject(new Error('Timeout for selector: ' + selector));
          }, timeout);
        });
      };
      
      // Helper function to simulate a realistic user click
      const simulateClick = (element) => {
        if (!element) {
            console.error('SimulateClick called on a null element.');
            return;
        }
        console.log('Simulating click on:', element);
        const events = ['mousedown', 'mouseup', 'click'];
        events.forEach(type => {
            const event = new MouseEvent(type, { bubbles: true, cancelable: true, view: window });
            element.dispatchEvent(event);
        });
      };

      try {
        // For Perplexity, try to focus the main search/input textarea
        const searchInput = await waitForElement('textarea, input[type="text"]');
        console.log('Step: Found search input field.');
        searchInput.focus();
        
        console.log('--- PerplexityDesk: SUCCESS! Search input focused. ---');

      } catch (error) {
        console.error('PerplexityDesk Error during search sequence:', error.message);
      }
    })();
  `;

  targetView.webContents.executeJavaScript(script).catch(console.error);
}


function getSettings() {
  try {
    if (fs.existsSync(settingsPath)) {
      const savedSettings = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'));
      // Ensure new settings have a default value if not present
      const combinedSettings = {
          ...defaultSettings,
          ...savedSettings,
          shortcuts: { ...defaultSettings.shortcuts, ...savedSettings.shortcuts },
          showInTaskbar: savedSettings.showInTaskbar === undefined ? false : savedSettings.showInTaskbar
      };
      return { ...combinedSettings, translations };
    }
  } catch (e) {
    console.error("Couldn't read settings, falling back to default.", e);
  }
  return { ...defaultSettings, translations };
}
function createNotificationWindow() {
  if (notificationWin) {
    notificationWin.focus();
    return;
  }

  notificationWin = new BrowserWindow({
    width: 550, 
    height: 450,
    frame: false,
    alwaysOnTop: true,
    show: false,
    transparent: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
    }
  });

  notificationWin.loadFile('notification.html');

  notificationWin.once('ready-to-show', () => {
    notificationWin.show();
  });

  notificationWin.on('closed', () => {
    notificationWin = null;
  });
}
function sendToNotificationWindow(data) {
  if (!notificationWin || notificationWin.isDestroyed()) return;
  const wc = notificationWin.webContents;
  const send = () => wc.send('notification-data', data);
  if (wc.isLoadingMainFrame()) {
    wc.once('did-finish-load', send);
  } else {
    send();
  }
}

async function checkForNotifications(isManualCheck = false) {
  if (isManualCheck) {
    createNotificationWindow();
    if (!notificationWin) return;
  }

  const sendToNotificationWindow = (data) => {
    if (!notificationWin || notificationWin.isDestroyed()) return;
    const wc = notificationWin.webContents;
    const send = () => wc.send('notification-data', data);
    if (wc.isLoadingMainFrame()) {
      wc.once('did-finish-load', send);
    } else {
      send();
    }
  };

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 15000);

  try {
    const response = await fetch('https://latex-v25b.onrender.com/latest-messages', {
      cache: 'no-cache',
      signal: controller.signal
    });
    clearTimeout(timeoutId);

    if (!response.ok && response.status !== 404) {
      throw new Error(`Server error: ${response.status}`);
    }

    const messages = response.status === 404 ? [] : await response.json();

    if (messages.length > 0) {
      const latestMessage = messages[0];
      if (latestMessage.id !== settings.lastShownNotificationId) {
        console.log(`New notification found: ID ${latestMessage.id}`);
        settings.lastShownNotificationId = latestMessage.id;
        // We don't save the whole array in settings, just the ID of the newest one we've shown.
        saveSettings(settings);

        if (!notificationWin) createNotificationWindow();
        sendToNotificationWindow({ status: 'found', content: messages });
      } else if (isManualCheck) {
        sendToNotificationWindow({ status: 'no-new-message', content: messages });
      }
    } else {
      console.log('No messages found on server. Clearing local cache.');
      settings.lastShownNotificationId = null;
      saveSettings(settings);

      if (isManualCheck) {
        sendToNotificationWindow({ status: 'no-messages-ever' });
      }
    }
  } catch (error) {
    clearTimeout(timeoutId);
    console.error('Failed to check for notifications:', error.message);
    if (isManualCheck && notificationWin) {
      const errorMessage = (error.name === 'AbortError')
        ? 'The request timed out.'
        : error.message;
      sendToNotificationWindow({ status: 'error', message: errorMessage });
    }
  }
}

let notificationIntervalId = null;

function scheduleNotificationCheck() {
  // נקה את האינטרוול הקודם אם קיים
  if (notificationIntervalId) {
    clearInterval(notificationIntervalId);
    notificationIntervalId = null;
  }

  // אם המשתמש רוצה בדיקה אוטומטית, הגדר אותה מחדש
  if (settings.autoCheckNotifications) {
    const halfHourInMs = 30 * 60 * 1000; 
    notificationIntervalId = setInterval(checkForNotifications, halfHourInMs);
  }
}
function saveSettings(settings) {
  try {
    fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2), 'utf-8');
  } catch (e) {
    console.error("Failed to save settings.", e);
  }
}

let settings = getSettings();

// ================================================================= //
// Global Settings and Variables
// ================================================================= //
const margin = 20;
const originalSize = { width: 500, height: 650 };
const canvasSize = { width: 1400, height: 800 };
const detachedViews = new Map();

// ================================================================= //
// Application Management Functions
// ================================================================= //

function setAutoLaunch(shouldEnable) {
    if (shouldEnable) {
        autoLauncher.enable();
    } else {
        autoLauncher.disable();
    }
}

function registerShortcuts() {
    // Unregister all shortcuts before registering new ones to avoid conflicts
    globalShortcut.unregisterAll();
    const shortcuts = settings.shortcuts;

    // Register show/hide shortcut regardless of global settings
if (shortcuts.showHide) {
  globalShortcut.register(shortcuts.showHide, () => {
    const allWindows = BrowserWindow.getAllWindows();

    // חדש: סינון חלונות פנימיים (כמו חלון הסקרייפ)
    const userWindows = allWindows.filter(w => !w.__internal);

    if (userWindows.length === 0) return;

    const shouldShow = userWindows.some(win => !win.isVisible());

    if (!shouldShow) {
      isUserTogglingHide = true;
      setTimeout(() => { isUserTogglingHide = false; }, 500);
    }

    userWindows.forEach(win => {
      if (shouldShow) {
        if (win.isMinimized()) win.restore();
        win.show();
      } else {
        win.hide();
      }
    });

    if (shouldShow) {
      // החזרת הפוקוס/AlwaysOnTop רק על חלון “אמיתי” של המשתמש
      const focused = userWindows.find(w => w.isFocused());
      lastFocusedWindow = (focused && !focused.isDestroyed())
        ? focused
        : (userWindows[0] || null);

      if (lastFocusedWindow && !lastFocusedWindow.isDestroyed()) {
        setTimeout(() => {
          forceOnTop(lastFocusedWindow);
          const view = lastFocusedWindow.getBrowserView();
          if (view && view.webContents && !view.webContents.isDestroyed()) {
            view.webContents.focus();
          }
        }, 100);
      }
    }
  });
}


    // Prepare local shortcuts, excluding the one that's always global
    const localShortcuts = { ...settings.shortcuts };
    delete localShortcuts.showHide;

    if (settings.shortcutsGlobal) {
        console.log('Registering GLOBAL shortcuts.');
        // Register all other shortcuts globally
        for (const action in localShortcuts) {
                 if (action === 'findInPage') continue; 
            if (localShortcuts[action] && shortcutActions[action]) {
                globalShortcut.register(localShortcuts[action], shortcutActions[action]);
            }
        }
        // Tell renderer to clear any local shortcuts
broadcastToAllWebContents('set-local-shortcuts', {});
    } else {
        console.log('Registering LOCAL shortcuts.');
        // Tell renderer to set local shortcuts
broadcastToAllWebContents('set-local-shortcuts', localShortcuts);
    }
}
function broadcastToAllWebContents(channel, data) {
  BrowserWindow.getAllWindows().forEach(win => {
    if (!win || win.isDestroyed()) return;

    if (win.webContents && !win.webContents.isDestroyed()) {
      win.webContents.send(channel, data);
    }
    const view = win.getBrowserView();
    if (view && view.webContents && !view.webContents.isDestroyed()) {
      view.webContents.send(channel, data);
    }
  });
}

function broadcastToWindows(channel, data) {
    BrowserWindow.getAllWindows().forEach(win => {
        if (win && !win.isDestroyed()) {
            win.webContents.send(channel, data);
        }
    });
}

const shortcutActions = {
    quit: () => app.quit(),
    closeWindow: () => {
        const focusedWindow = BrowserWindow.getFocusedWindow();
        if (focusedWindow) {
            const allWindows = BrowserWindow.getAllWindows();
            if (allWindows.length > 1) {
                focusedWindow.close();
            } else {
                focusedWindow.hide();
            }
        }
    },
    findInPage: () => {
        const focusedWindow = BrowserWindow.getFocusedWindow();
        if (focusedWindow) {
            const view = focusedWindow.getBrowserView();
            if (view && !view.webContents.isDestroyed()) {
                view.webContents.send('show-find-bar');
            }
        }
    },
    newWindow: () => createWindow(),
    newChatPro: () => {
        const focusedWindow = BrowserWindow.getFocusedWindow();
        if (!focusedWindow || !focusedWindow.appMode) return;
        const view = focusedWindow.getBrowserView();
        if (!view) return;

        // For Perplexity, create a new thread
        view.webContents.loadURL('https://www.perplexity.ai/');
    },
    newChatFlash: () => {
        const focusedWindow = BrowserWindow.getFocusedWindow();
        if (!focusedWindow || !focusedWindow.appMode) return;
        const view = focusedWindow.getBrowserView();
        if (!view) return;

        // For Perplexity, create a new thread
        view.webContents.loadURL('https://www.perplexity.ai/');
    },
    search: () => {
        const focusedWindow = BrowserWindow.getFocusedWindow();
        if (!focusedWindow || !focusedWindow.appMode) return;
        const view = focusedWindow.getBrowserView();
        if (!view) return;

        if (!focusedWindow.isVisible()) focusedWindow.show();
        if (focusedWindow.isMinimized()) focusedWindow.restore();
        focusedWindow.focus();

        // Trigger search in Perplexity using keyboard shortcut
        const script = `
            (function() {
                // Try to focus search input or trigger new thread
                const searchInput = document.querySelector('textarea, input[type="text"]');
                if (searchInput) {
                    searchInput.focus();
                    searchInput.click();
                }
            })();
        `;
        view.webContents.executeJavaScript(script).catch(console.error);
    },
    showInstructions: () => {
        const focusedWindow = BrowserWindow.getFocusedWindow();
        if (focusedWindow && !focusedWindow.isDestroyed()) {
            const view = focusedWindow.getBrowserView();
            if (view) {
                focusedWindow.removeBrowserView(view);
                detachedViews.set(focusedWindow, view); 
            }
            focusedWindow.loadFile('onboarding.html');
            setCanvasMode(false, focusedWindow); 
        }
    },
    refresh: () => reloadFocusedView(),
    screenshot: () => {
        let isScreenshotProcessActive = false;
        let screenshotTargetWindow = null;

        if (isQuitting || isScreenshotProcessActive) {
            return;
        }
        isScreenshotProcessActive = true;
        
        let targetWin = BrowserWindow.getFocusedWindow();
        if (!targetWin) {
            if (lastFocusedWindow && !lastFocusedWindow.isDestroyed()) {
                targetWin = lastFocusedWindow;
            } else {
                const allWindows = BrowserWindow.getAllWindows();
                targetWin = allWindows.length > 0 ? allWindows[0] : null;
            }
        }
        
        if (!targetWin) {
            isScreenshotProcessActive = false;
            return;
        }
        
        screenshotTargetWindow = targetWin;
        proceedWithScreenshot();

        function proceedWithScreenshot() {
            clipboard.clear();
            let cmd, args;
            if (process.platform === 'win32') {
                cmd = 'explorer';
                args = ['ms-screenclip:'];
            } else {
                cmd = 'screencapture';
                args = ['-i', '-c'];
            }
            const snippingTool = spawn(cmd, args, { detached: true, stdio: 'ignore' });
            snippingTool.unref();

            let processExited = false;
            snippingTool.on('exit', () => { processExited = true; });
            snippingTool.on('error', (err) => {
                console.error('Failed to start snipping tool:', err);
                isScreenshotProcessActive = false;
            });

            let checkAttempts = 0;
            const maxAttempts = 60;
            const intervalId = setInterval(() => {
                const image = clipboard.readImage();
                if (!image.isEmpty() && processExited) {
                    clearInterval(intervalId);
                    if (screenshotTargetWindow && !screenshotTargetWindow.isDestroyed()) {
                        if (!screenshotTargetWindow.isVisible()) screenshotTargetWindow.show();
                        if (screenshotTargetWindow.isMinimized()) screenshotTargetWindow.restore();
                        screenshotTargetWindow.setAlwaysOnTop(true);
                        screenshotTargetWindow.focus();
                        const viewInstance = screenshotTargetWindow.getBrowserView();
                        if (viewInstance && viewInstance.webContents) {
                            setTimeout(() => {
                                viewInstance.webContents.focus();
                                viewInstance.webContents.paste();
                                console.log('Screenshot pasted!');
                                setTimeout(() => {
                                    if (screenshotTargetWindow && !screenshotTargetWindow.isDestroyed()) {
                                        screenshotTargetWindow.setAlwaysOnTop(settings.alwaysOnTop);
                                    }
                                }, 500);
                            }, 200);
                        }
                    }
                    isScreenshotProcessActive = false;
                    screenshotTargetWindow = null;
                } else if (checkAttempts++ > maxAttempts) {
                    clearInterval(intervalId);
                    isScreenshotProcessActive = false;
                    screenshotTargetWindow = null;
                }
            }, 500);
        }
    }
};
ipcMain.on('start-find-in-page', (event, searchText, findNext = true) => {
    const focusedWindow = BrowserWindow.getFocusedWindow();
    if (focusedWindow) {
        const view = focusedWindow.getBrowserView();
        if (view && !view.webContents.isDestroyed()) {
            if (searchText.trim() === '') { // <-- Fix: Check for empty string
                view.webContents.stopFindInPage('clearSelection');
                return;
            }
            view.webContents.findInPage(searchText, { findNext: findNext });
        }
    }
});

ipcMain.on('stop-find-in-page', (event, action) => {
    const focusedWindow = BrowserWindow.getFocusedWindow();
    if (focusedWindow) {
        const view = focusedWindow.getBrowserView();
        if (view && !view.webContents.isDestroyed()) {
            view.webContents.stopFindInPage(action);
        }
    }
});


ipcMain.on('execute-shortcut', (event, action) => {
    if (shortcutActions[action]) {
        shortcutActions[action]();
    }
});

function createWindow(state = null) {
    const newWin = new BrowserWindow({
        width: originalSize.width,
        height: originalSize.height,
        skipTaskbar: !settings.showInTaskbar,
        frame: false,
        backgroundColor: '#1E1E1E', // <--- הוסף את השורה הזו
        alwaysOnTop: settings.alwaysOnTop,
        fullscreenable: false,
        focusable: true,
        icon: path.join(__dirname, 'icon.ico'),
        show: true,
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            partition: SESSION_PARTITION
        }
    });

    if (settings.alwaysOnTop) {
        newWin.setAlwaysOnTop(true, 'screen-saver');
        if (process.platform === 'darwin') {
            newWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
        }
    }

    // Attach custom properties for state management
    newWin.isCanvasActive = false;
    newWin.prevBounds = null;
    newWin.appMode = null; // Initialize appMode property

    newWin.webContents.on('did-finish-load', () => {
        const themeToSend = settings.theme === 'system' 
            ? (nativeTheme.shouldUseDarkColors ? 'dark' : 'light') 
            : settings.theme;
        newWin.webContents.send('theme-updated', themeToSend);
        
        if (!settings.shortcutsGlobal) {
            const localShortcuts = { ...settings.shortcuts };
            delete localShortcuts.showHide;
            newWin.webContents.send('set-local-shortcuts', localShortcuts);
        }
    });

    newWin.on('focus', () => {
        if (settings.alwaysOnTop) newWin.setAlwaysOnTop(true);
        setTimeout(() => {
            if (newWin && !newWin.isDestroyed() && newWin.isFocused()) {
                const view = newWin.getBrowserView();
                if (view && view.webContents && !view.webContents.isDestroyed()) {
                    view.webContents.focus();
                }
            }
        }, 100);
        
        const findShortcut = settings.shortcuts.findInPage;
        if (findShortcut) {
            globalShortcut.register(findShortcut, shortcutActions.findInPage);
        }
    });

    newWin.on('blur', () => {
        const findShortcut = settings.shortcuts.findInPage;
        if (findShortcut) {
            globalShortcut.unregister(findShortcut);
        }
    });

    newWin.on('closed', () => {
        detachedViews.delete(newWin);
    });

if (state) {
    // שחזור מצב החלון
    if (state.bounds) newWin.setBounds(state.bounds);
    
    // טעינת Perplexity עם ה-URL המשוחזר
    loadPerplexity(state.mode || settings.defaultMode, newWin, state.url);
    
    // אם יש URL ספציפי, זה אומר שזה צ'אט קיים שצריך לשחזר את הכותרת שלו
    if (state.url && state.url !== 'https://www.perplexity.ai/') {
        console.log('Restoring window with specific chat URL:', state.url);
    }
} else if (!settings.onboardingShown) {
        newWin.loadFile('onboarding.html');
    } else {
        loadPerplexity('perplexity', newWin);
    }
    return newWin; // <--- הוסף את השורה הזאת בסוף הפונקציה
}

function loadPerplexity(mode, targetWin, initialUrl) {
    if (!targetWin || targetWin.isDestroyed()) return;

    targetWin.appMode = mode;
    const PERPLEXITY_URL = 'https://www.perplexity.ai/';
    const PERPLEXITY_PRO_URL = 'https://www.perplexity.ai/';
    const url = initialUrl || PERPLEXITY_URL;
    
    let loginWin = null;
// בקובץ main.js - תקן את הפונקציה createAndManageLoginWindow
const createAndManageLoginWindow = async (loginUrl) => {
    if (loginWin && !loginWin.isDestroyed()) {
        loginWin.focus();
        return;
    }

    loginWin = new BrowserWindow({
        width: 700,
        height: 780,
        frame: true,
        autoHideMenuBar: true,
        alwaysOnTop: true,
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            nodeIntegration: false,
            contextIsolation: true,
            javascript: true,
            webSecurity: true,
            allowRunningInsecureContent: false,
            experimentalFeatures: false,
            userAgent: STABLE_USER_AGENT
        }
    });

    // נקה את כל נתוני הסשן של חלון ההתחברות
    try {
        await loginWin.webContents.session.clearStorageData({
            storages: ['cookies', 'localstorage'],
            origins: ['https://accounts.google.com', 'https://google.com'] 
        });
        console.log('Login window session cleared for a fresh login attempt.');
    } catch (error) {
        console.error('Failed to clear login window session storage:', error);
    }

    // Prevent unexpected new windows during login flow
    loginWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    loginWin.loadURL(loginUrl);

    loginWin.on('closed', () => {
        loginWin = null;
    });

    // התיקון המרכזי - רק כאן מטפלים בהעברת העוגיות
    loginWin.webContents.on('did-navigate', async (event, navigatedUrl) => {
        const isLoginSuccess = navigatedUrl.startsWith(PERPLEXITY_URL);
        
        if (isLoginSuccess) {
            console.log('Login successful in isolated window. Transferring session...');
            
            try {
                const isolatedSession = loginWin.webContents.session;
                const mainSession = session.fromPartition(SESSION_PARTITION);
                const googleCookies = await isolatedSession.cookies.get({ domain: '.google.com' });

                if (googleCookies.length === 0) {
                    console.warn("Login successful, but no cookies found to transfer.");
                } else {
                    let successfulTransfers = 0;
                    for (const cookie of googleCookies) {
                        try {
                            const cookieUrl = `https://${cookie.domain.startsWith('.') ? 'www' : ''}${cookie.domain}${cookie.path}`;

                            const newCookie = {
                                url: cookieUrl,
                                name: cookie.name,
                                value: cookie.value,
                                path: cookie.path,
                                secure: cookie.secure,
                                httpOnly: cookie.httpOnly,
                                expirationDate: Math.floor(Date.now() / 1000) + (365 * 24 * 60 * 60),
                                session: false,
                                sameSite: cookie.sameSite
                            };

                            if (!cookie.name.startsWith('__Host-')) {
                                newCookie.domain = cookie.domain;
                            }

                            await mainSession.cookies.set(newCookie);
                            successfulTransfers++;
                        } catch (cookieError) {
                            console.warn(`Could not transfer cookie "${cookie.name}": ${cookieError.message}`);
                        }
                    }
                    console.log(`${successfulTransfers}/${googleCookies.length} cookies transferred successfully.`);
                }

                // Ensure transferred cookies are immediately written to disk
                try {
                    await mainSession.cookies.flushStore();
                } catch (flushErr) {
                    console.error('Failed to flush cookies store:', flushErr);
                }

                // סגור את חלון ההתחברות
                if (loginWin && !loginWin.isDestroyed()) {
                    loginWin.close();
                }
                
                // רענן את כל החלונות
                BrowserWindow.getAllWindows().forEach(win => {
                    if (win && !win.isDestroyed() && (!loginWin || win.id !== loginWin.id)) {
                        const view = win.getBrowserView();
                        if (view && view.webContents && !view.webContents.isDestroyed()) {
                            console.log(`Reloading view for window ID: ${win.id}`);
                            view.webContents.reload();
                        }
                    }
                });

                // **התיקון המרכזי - שלח הודעה ל-agent רק פה**
                
            } catch (error) {
            }
        }
    });
};

    // --- הגדרת החלון הראשי (נשאר כפי שהיה) ---
    const existingView = targetWin.getBrowserView();
    if (existingView) {
        existingView.webContents.loadURL(url);
        return;
    }

    targetWin.loadFile('drag.html');

    const newView = new BrowserView({
        webPreferences: {
            partition: SESSION_PARTITION, // הוא חייב להישאר עם partition כדי לשמור את הסשן
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nativeWindowOpen: true
        }
    });

    // יירוט ניתובים ופופ-אפים שקורא לפונקציה שיוצרת את החלון החיצוני
    newView.webContents.setWindowOpenHandler(({ url: popupUrl }) => {
        const isGoogleLogin = /^https:\/\/accounts\.google\.com\//.test(popupUrl);
        if (isGoogleLogin) {
            createAndManageLoginWindow(popupUrl);
            return { action: 'deny' }; 
        }
        shell.openExternal(popupUrl);
        return { action: 'deny' };
    });
    newView.webContents.on('will-navigate', async (event, navigationUrl) => {
        const isGoogleAccountUrl = /^https:\/\/accounts\.google\.com\//.test(navigationUrl);

        if (isGoogleAccountUrl) {
            // ירט תמיד את הניווט כדי שנוכל לטפל בו בעצמנו
            event.preventDefault();

            // בדוק אם זו כתובת התנתקות (היא בדרך כלל מכילה 'Logout')
            const isSignOutUrl = navigationUrl.includes('/Logout');

            if (isSignOutUrl) {
                // --- טיפול בהתנתקות ---
                console.log('Sign-out detected. Clearing main application session...');
                try {
                    const mainSession = session.fromPartition(SESSION_PARTITION);
                    // נקה את כל העוגיות והאחסון של הסשן הראשי
                    await mainSession.clearStorageData({ storages: ['cookies', 'localstorage'] });
                    try {
                        await mainSession.cookies.flushStore();
                    } catch (flushErr) {
                        console.error('Failed to flush cookies store after sign-out:', flushErr);
                    }
                    console.log('Main session cleared. Reloading the view to show logged-out state.');

                    // רענן את התצוגה כדי להציג את מסך ההתחברות של Gemini
                    if (newView && !newView.webContents.isDestroyed()) {
                        newView.webContents.reload();
                    }
                } catch (error) {
                    console.error('Failed to clear main session on sign-out:', error);
                }
            } else {
                // --- טיפול בהתחברות או הוספת חשבון ---
                // זה המצב הרגיל של פתיחת חלון חיצוני
                console.log('Sign-in or Add Account detected. Opening isolated login window.');
                await createAndManageLoginWindow(navigationUrl);
            }
        } else if (navigationUrl.startsWith('file://')) {
            event.preventDefault();
        }
    });
    
    // שאר הקוד של הפונקציה
    newView.webContents.on('found-in-page', (event, result) => {
        if (event.sender && !event.sender.isDestroyed()) {
            event.sender.send('find-in-page-result', result);
        }
    });

    newView.webContents.loadURL(url);
    
    targetWin.setBrowserView(newView);
    
    const bounds = targetWin.getBounds();
    newView.setBounds({ x: 0, y: 30, width: bounds.width, height: bounds.height - 30 });
    newView.setAutoResize({ width: true, height: true });
    
if (initialUrl && initialUrl !== PERPLEXITY_URL) {
// Add this function to main.js to replace the existing waitForTitleAndUpdate
const waitForTitleAndUpdate = async () => {
  let attempts = 0;
  const maxAttempts = 20; 
  
  while (attempts < maxAttempts) {
    try {
      await new Promise(resolve => setTimeout(resolve, 500));
      
      // Simpler, more robust script that's less likely to throw errors
      const title = await newView.webContents.executeJavaScript(`
        (function() {
          try {
            // Simple helper function
            const text = el => el ? (el.textContent || el.innerText || '').trim() : '';
            
            // Try multiple selector strategies, from most specific to most general
            const selectors = [
              '.conversation.selected .conversation-title',
              'li.active a.prompt-link',
              '[data-test-id="conversation-title"]',
              'h1.conversation-title',
              '.conversation-title',
              '.chat-title',
              'article h1'
            ];
            
            // Try each selector
            for (const selector of selectors) {
              const el = document.querySelector(selector);
              if (el) {
                const t = text(el);
                if (t && t !== 'Perplexity' && t !== 'New Chat') return t;
              }
            }
            
            // Try URL-based extraction as fallback
            const urlMatch = location.href.match(/\\/chat\\/([^\\/\\?]+)/);
            if (urlMatch) {
              return decodeURIComponent(urlMatch[1]).replace(/[-_]/g, ' ');
            }
            
            // Final fallbacks
            const firstUserMsg = document.querySelector('user-query .query-text');
            if (firstUserMsg) {
              const t = text(firstUserMsg);
              return t.length > 50 ? t.substring(0, 50) + '...' : t;
            }
            
            return document.title || 'Restored Chat';
          } catch (e) {
            // Return a safe value if anything goes wrong
            return 'Restored Chat';
          }
        })();
      `, true);
      
      if (title && title.trim() !== '') {
        console.log('Found chat title after restore:', title);
        if (!targetWin.isDestroyed()) {
          targetWin.webContents.send('update-title', title);
        }
        break; // Found title, exit loop
      }
      
      attempts++;
    } catch (e) {
      console.warn('Failed to read title on attempt', attempts + 1, ':', e.message);
      attempts++;
    }
  }
  
  if (attempts >= maxAttempts) {
    console.log('Could not find chat title after restore, using fallback');
    if (!targetWin.isDestroyed()) {
      targetWin.webContents.send('update-title', 'Restored Chat');
    }
  }
};
  
  // התחל את התהליך אחרי שהדף נטען
  newView.webContents.once('did-finish-load', () => {
    setTimeout(waitForTitleAndUpdate, 1000); // המתנה נוספת לוודא שכל הדינמיקה של Gemini נטענה
  });
  
  // גם מאזין לשינויים בדף (למקרה של SPA navigation)
  newView.webContents.on('did-navigate-in-page', waitForTitleAndUpdate);
}
    if (!settings.shortcutsGlobal) {
        const localShortcuts = { ...settings.shortcuts };
        delete localShortcuts.showHide;
        const sendShortcuts = () => {
            if (!settings.shortcutsGlobal && newView.webContents && !newView.webContents.isDestroyed()) {
                newView.webContents.send('set-local-shortcuts', localShortcuts);
            }
        };
        sendShortcuts();
        newView.webContents.on('did-finish-load', sendShortcuts);
    }
}
// ================================================================= //
// Animation and Resizing Functions (Unchanged from original)
// ================================================================= //

async function setCanvasMode(isCanvas, targetWin) {
  if (!settings.enableCanvasResizing) {
    return;
  }
  if (!targetWin || targetWin.isDestroyed() || isCanvas === targetWin.isCanvasActive) {
    return;
  }

  const activeView = targetWin.getBrowserView();
  targetWin.isCanvasActive = isCanvas;
  const currentBounds = targetWin.getBounds();
  if (targetWin.isMinimized()) targetWin.restore();

  let scrollY = 0;
  if (activeView) {
    try {
      scrollY = await activeView.webContents.executeJavaScript(`(document.scrollingElement || document.documentElement).scrollTop`);
    } catch (e) {
      console.error('Could not read scroll position:', e);
    }
  }

  if (isCanvas) {
    if (!activeView) {
      console.warn("Canvas mode requested, but no active view found. Aborting.");
      targetWin.isCanvasActive = false;
      return;
    }

    targetWin.prevBounds = { ...currentBounds };
    const display = screen.getDisplayMatching(currentBounds);
    const workArea = display.workArea;
    const targetWidth = Math.min(canvasSize.width, workArea.width - margin * 2);
    const targetHeight = Math.min(canvasSize.height, workArea.height - margin * 2);
    const newX = Math.max(workArea.x + margin, Math.min(currentBounds.x, workArea.x + workArea.width - targetWidth - margin));
    const newY = Math.max(workArea.y + margin, Math.min(currentBounds.y, workArea.y + workArea.height - targetHeight - margin));

    animateResize({ x: newX, y: newY, width: targetWidth, height: targetHeight }, targetWin, activeView);
  } else {
    if (targetWin.prevBounds) {
      animateResize(targetWin.prevBounds, targetWin, activeView);
      targetWin.prevBounds = null;
    } else {
      const newBounds = { ...originalSize, x: currentBounds.x, y: currentBounds.y };
      animateResize(newBounds, targetWin, activeView);
      // Center window only when returning to default size
      setTimeout(() => { if (targetWin && !targetWin.isDestroyed()) targetWin.center(); }, 210);
    }
  }

  if (activeView) {
    setTimeout(() => {
      if (activeView && activeView.webContents && !activeView.webContents.isDestroyed()) {
        activeView.webContents.executeJavaScript(`(document.scrollingElement || document.documentElement).scrollTop = ${scrollY};`).catch(console.error);
      }
    }, 300);
  }
}
function animateResize(targetBounds, activeWin, activeView, duration_ms = 200) {
  if (!activeWin || activeWin.isDestroyed()) return;

  const start = activeWin.getBounds();
  const steps = 20;
  const interval = duration_ms / steps;
  const delta = {
    x: (targetBounds.x - start.x) / steps,
    y: (targetBounds.y - start.y) / steps,
    width: (targetBounds.width - start.width) / steps,
    height: (targetBounds.height - start.height) / steps
  };
  let i = 0;

  function step() {
    i++;
    const b = {
      x: Math.round(start.x + delta.x * i),
      y: Math.round(start.y + delta.y * i),
      width: Math.round(start.width + delta.width * i),
      height: Math.round(start.height + delta.height * i)
    };
    if (activeWin && !activeWin.isDestroyed()) {
      activeWin.setBounds(b);
      if (activeView && activeView.webContents && !activeView.webContents.isDestroyed()) {
        activeView.setBounds({ x: 0, y: 30, width: b.width, height: b.height - 30 });
      }
      if (i < steps) setTimeout(step, interval);
    }
  }
  step();
}
// ================================================================= //
// Handling files from context menu and single instance lock
// ================================================================= //

let filePathToProcess = null;

// Handle file path argument if the app is opened with a file
if (process.argv.length >= 2 && !process.argv[0].includes('electron')) {
    const potentialPath = process.argv[1];
    if (fs.existsSync(potentialPath)) {
        filePathToProcess = potentialPath;
    }
}

// Single instance lock to prevent multiple app windows
const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
    app.quit();
} else {
    app.on('second-instance', (event, commandLine, workingDirectory) => {
        // Someone tried to run a second instance.
        let targetWin = BrowserWindow.getAllWindows().pop() || null;

        if (targetWin) {
            if (targetWin.isMinimized()) targetWin.restore();
            targetWin.focus();

            // Check for a file path in the command line of the second instance
            const potentialPath = commandLine.find(arg => fs.existsSync(arg));
            if (potentialPath) {
                handleFileOpen(potentialPath);
            }
        }
    });
}

function handleFileOpen(filePath) {
    let targetWin = BrowserWindow.getFocusedWindow();

    if (!targetWin) {
        // If no window is focused, try to get the last created one.
        const allWindows = BrowserWindow.getAllWindows();
        if (allWindows.length > 0) {
            targetWin = allWindows[allWindows.length - 1];
        }
    }

    // If still no window, store for later.
    if (!targetWin) {
        filePathToProcess = filePath;
        return;
    }

    const targetView = targetWin.getBrowserView();
    if (!targetView) {
        // If the view isn't ready, store for later.
        filePathToProcess = filePath;
        return;
    }


    try {
        // Bring the window to the front and give it focus
        if (!targetWin.isVisible()) targetWin.show();
        if (targetWin.isMinimized()) targetWin.restore();
        targetWin.setAlwaysOnTop(true); // Temporarily bring to front to ensure it gets focus
        targetWin.focus();
        targetWin.moveTop();

        // Check file type to handle images and other files correctly
        const ext = path.extname(filePath).toLowerCase();
        if (['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp'].includes(ext)) {
            const image = nativeImage.createFromPath(filePath);
            clipboard.writeImage(image);
        } else {
            // For other files (PDF, TXT, etc.), we put the file on the clipboard
            // This mimics the "Copy" action in the file explorer.
            // Note: This works reliably on Windows. macOS/Linux support can vary.
if (process.platform === 'win32') {
  // 1. בונים את מבנה ה-DROPFILES (20 בתים)  
  const dropFilesStruct = Buffer.alloc(20);
  // pFiles = 20 (היסט השורה הראשונה שבה מתחיל רשימת השמות)
  dropFilesStruct.writeUInt32LE(20, 0);
  // fWide = 1 (UTF-16)
  dropFilesStruct.writeUInt32LE(1, 16);

  // 2. כותבים את השם (Unicode, null-terminated)
  const utf16Path = filePath + '\0';
  const pathBuffer = Buffer.from(utf16Path, 'ucs2');
  
  // 3. מסיימים ב-double-null כדי לסמן סוף הרשימה
  const terminator = Buffer.from('\0\0', 'ucs2');

  // 4. מאחדים הכל ויוצקים ל-clipboard
  const dropBuffer = Buffer.concat([dropFilesStruct, pathBuffer, terminator]);
  clipboard.writeBuffer('CF_HDROP', dropBuffer);

} else {
  // macOS/Linux או כ fallback: רק טקסט
  clipboard.write({ text: filePath });
}

        }

        // Give the OS a moment to process the clipboard command
        setTimeout(() => {
            if (targetWin && !targetWin.isDestroyed() && targetView && targetView.webContents) {
                targetView.webContents.focus();
                targetView.webContents.paste();
                console.log('Pasting file from clipboard:', filePath);

                // Restore the original alwaysOnTop setting after a moment
                setTimeout(() => {
                    if (targetWin && !targetWin.isDestroyed()) {
                       targetWin.setAlwaysOnTop(settings.alwaysOnTop);
                    }
                }, 200);
            }
            filePathToProcess = null; // Clear the path after processing
        }, 300); // A slightly longer delay for file system operations

    } catch (error) {
        console.error('Failed to process file for pasting:', error);
        dialog.showErrorBox('File Error', 'Could not copy the selected file to the clipboard.');
        if (targetWin) { // Restore alwaysOnTop setting even on error
            targetWin.setAlwaysOnTop(settings.alwaysOnTop);
        }
    }
}
ipcMain.on('select-app-mode', (event, mode) => {
    const senderWindow = BrowserWindow.fromWebContents(event.sender);
    if (senderWindow && !senderWindow.isDestroyed()) {
        // --- שחזור גודל החלון המקורי ---
        senderWindow.setResizable(true); // אפשר שינוי גודל מחדש
        senderWindow.setBounds(originalSize);
        senderWindow.center();
        // ------------------------------------

        loadPerplexity(mode, senderWindow);
    }
});
ipcMain.on('toggle-full-screen', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win && !win.isDestroyed()) {
        if (win.isMaximized()) {
            win.unmaximize();
            // החזר את מצב "תמיד למעלה" המקורי מההגדרות
            win.setAlwaysOnTop(settings.alwaysOnTop, 'screen-saver');
            win.focus(); // ודא שהחלון נשאר בפוקוס
        } else {
            // כבה זמנית את "תמיד למעלה" לפני ההגדלה
            win.setAlwaysOnTop(false);
            win.maximize();
            win.focus(); // ודא שהחלון נשאר בפוקוס
        }
    }
});

/**
 * Sends an error report to the server.
 * @param {Error} error The error object to report.
 */
async function reportErrorToServer(error) {
    if (!error) return;
    console.error('Reporting error to server:', error);
    try {
        await fetch('https://latex-v25b.onrender.com/error', { // ודא שזו כתובת ה-worker שלך
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                version: app.getVersion(),
                error: error.message,
                stack: error.stack,
                platform: process.platform
            })
        });
    } catch (fetchError) {
        console.error('Could not send error report:', fetchError.message);
    }
}
// ================================================================= //
// Theme Management
// ================================================================= //

function broadcastThemeChange(newTheme) {
    const themeToSend = newTheme === 'system'
        ? (nativeTheme.shouldUseDarkColors ? 'dark' : 'light')
        : newTheme;

    // השתמש בפונקציה הזו כדי לשלוח את העדכון גם לחלון הראשי וגם ל-BrowserView
    broadcastToAllWebContents('theme-updated', themeToSend);
}
function syncThemeWithWebsite(theme) {
    if (['light', 'dark', 'system'].includes(theme)) {
        nativeTheme.themeSource = theme;
    }
}

nativeTheme.on('updated', () => {
    if (settings.theme === 'system') {
        broadcastThemeChange('system');
    }
});

ipcMain.handle('theme:get-resolved', () => {
    const theme = settings.theme;
    return theme === 'system' ? (nativeTheme.shouldUseDarkColors ? 'dark' : 'light') : theme;
});

ipcMain.handle('theme:get-setting', () => {
    return settings.theme;
});

ipcMain.on('theme:set', (event, newTheme) => {
    settings.theme = newTheme;
    saveSettings(settings);
    broadcastThemeChange(newTheme);
    syncThemeWithWebsite(newTheme);
});

// ================================================================= //
// App Lifecycle
// ================================================================= //
app.whenReady().then(() => {
  syncThemeWithWebsite(settings.theme);
    if (settings.restoreWindows && Array.isArray(settings.savedWindows) && settings.savedWindows.length) {
      settings.savedWindows.forEach(state => createWindow(state));
    } else {
      createWindow();
    }
  const gemSession = session.fromPartition(SESSION_PARTITION);

gemSession.setUserAgent(REAL_CHROME_UA);
const sendPing = async () => {
    try {
        await fetch('https://latex-v25b.onrender.com/ping-stats', { // ודא שזו כתובת ה-worker שלך
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ version: app.getVersion() })
        });
        console.log('Analytics ping sent successfully.');
    } catch (error) {
        console.error('Failed to send analytics ping:', error.message);
    }
};
sendPing(); 
  // --- 1. טיפול בבקשות הרשאה (כמו מיקרופון) ---
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((webContents, permission, callback) => {
    // בדוק אם הבקשה היא עבור 'media' (כולל מיקרופון)
    if (permission === 'media') {
      // אשר את ההרשאה אוטומטית בכל פעם
      callback(true);
    } else {
      // סרב לכל בקשת הרשאה אחרת מטעמי אבטחה
      callback(false);
    }
  });

  // --- 2. פתרון לבאג צילום מסך ב-Windows שגורם לחלונות להיעלם ---
  const preventWindowHiding = () => {
    const allWindows = BrowserWindow.getAllWindows();
    allWindows.forEach(win => {
      if (win && !win.isDestroyed() && win.isVisible()) {
        // הגדר זמנית את החלון ל"תמיד למעלה" כדי למנוע ממנו להסתתר
        win.setAlwaysOnTop(true);
        setTimeout(() => {
          if (win && !win.isDestroyed()) {
            // החזר את הגדרת "תמיד למעלה" המקורית מההגדרות
            win.setAlwaysOnTop(settings.alwaysOnTop, 'screen-saver');
          }
        }, 3000); // שחזר את המצב אחרי 3 שניות
      }
    });
  };

  // --- 3. רישום קיצורי דרך והגדרות הפעלה ---
  registerShortcuts();
  if (settings.autoStart) {
    setAutoLaunch(true);
  }

  // --- 4. הגדרות מערכת העדכונים האוטומטית ---
  autoUpdater.autoDownload = false;
  autoUpdater.forceDevUpdateConfig = true; // טוב לבדיקות, יכול להישאר

  
  // --- 5. הפעלת מערכת הנוטיפיקציות מהשרת ---
  checkForNotifications(); // בצע בדיקה ראשונית אחת מיד עם הפעלת האפליקציה
  scheduleNotificationCheck();
  // --- 6. טיפול בפתיחת קובץ דרך "Open With" ---
  if (filePathToProcess) {
    const primaryWindow = BrowserWindow.getAllWindows()[0];
    if (primaryWindow) {
      const primaryView = primaryWindow.getBrowserView();
      if (primaryView) {
        // המתן עד שהתוכן של Gemini ייטען במלואו לפני הדבקת הקובץ
        primaryView.webContents.once('did-finish-load', () => {
          setTimeout(() => {
            handleFileOpen(filePathToProcess);
          }, 1000);
        });
      }
    }
  }
});
app.on('before-quit', () => {
  if (settings.restoreWindows) {
    const openWindows = BrowserWindow.getAllWindows().filter(w => !w.isDestroyed());
    settings.savedWindows = openWindows.map(w => {
      const view = w.getBrowserView();
      return {
        url: view && !view.webContents.isDestroyed() ? view.webContents.getURL() : null,
        bounds: w.getBounds(),
        mode: w.appMode || settings.defaultMode
      };
    });
  } else {
    settings.savedWindows = [];
  }
  saveSettings(settings);
});
app.on('will-quit', () => {
  isQuitting = true; // <-- Add this line
  globalShortcut.unregisterAll();
});

app.on('window-all-closed', () => {
  app.quit();
});
app.on('before-quit', async () => {
  try {
    const s = session.fromPartition(SESSION_PARTITION); // persist:perplexity-session
    if (s && s.cookies && typeof s.cookies.flushStore === 'function') {
      await s.cookies.flushStore();
    } else if (s && typeof s.flushStorageData === 'function') {
      // גרסאות Electron ישנות יותר
      await s.flushStorageData();
    }
  } catch (e) {
    console.error('Failed to flush cookies store:', e);
  }
});
ipcMain.on('check-for-updates', () => {
  openUpdateWindowAndCheck();
});
ipcMain.on('manual-check-for-notifications', () => {
  checkForNotifications(true); // true = isManualCheck
});
// === Update process management with feedback to the settings window ===
const sendUpdateStatus = (status, data = {}) => {
  const allWindows = BrowserWindow.getAllWindows();
  allWindows.forEach(win => {
    if (!win.isDestroyed()) {
      win.webContents.send('update-status', { status, ...data });
    }
  });
};
function openUpdateWindowAndCheck() {
    if (updateWin) {
        updateWin.focus();
        return;
    }

    const parentWindow = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
    updateWin = new BrowserWindow({
        width: 420, height: 500, frame: false, resizable: false, alwaysOnTop: true,
        show: false, parent: parentWindow, modal: true,
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
        }
    });

    updateWin.loadFile('update-available.html');

    updateWin.once('ready-to-show', async () => {
        updateWin.show();
        // שלב 1: שלח לחלון הודעה שאנחנו מתחילים לבדוק
        updateWin.webContents.send('update-info', { status: 'checking' });
        try {
            // שלב 2: רק עכשיו, התחל את תהליך הבדיקה ברקע
            await autoUpdater.checkForUpdates();
        } catch (error) {
            console.error('Manual update check failed:', error.message);
            if (updateWin && !updateWin.isDestroyed()) {
                updateWin.webContents.send('update-info', { 
                    status: 'error', 
                    message: 'Could not connect to GitHub to check for updates. Please check your internet connection or try again later. You can also check for new releases manually on the GitHub page.' 
                });
            }
        }
    });

    updateWin.on('closed', () => {
        updateWin = null;
    });
}
autoUpdater.on('checking-for-update', () => {
  sendUpdateStatus('checking');
});

autoUpdater.on('update-available', async (info) => {
    if (!updateWin) {
        // אם החלון לא נפתח ידנית, פתח אותו עכשיו (למקרה של בדיקה אוטומטית)
        openUpdateWindowAndCheck();
        return; // הפונקציה תקרא לעצמה שוב אחרי שהחלון יהיה מוכן
    }

    try {
        const { marked } = await import('marked');
        const options = { hostname: 'api.github.com', path: '/repos/tarunerror/PerplexityDesk/releases/latest', method: 'GET', headers: { 'User-Agent': 'PerplexityDesk-App' }};
        const req = https.request(options, (res) => {
            let data = '';
            res.on('data', (chunk) => { data += chunk; });
            res.on('end', () => {
                let releaseNotesHTML = '<p>Could not load release notes.</p>';
                try {
                    const releaseInfo = JSON.parse(data);
                    if (releaseInfo.body) { releaseNotesHTML = marked.parse(releaseInfo.body); }
                } catch (e) { console.error('Failed to parse release notes JSON:', e); }

                if (updateWin) {
                    updateWin.webContents.send('update-info', {
                        status: 'update-available',
                        version: info.version,
                        releaseNotesHTML: releaseNotesHTML
                    });
                }
            });
        });
        req.on('error', (e) => { if (updateWin) { updateWin.webContents.send('update-info', { status: 'error', message: e.message }); } });
        req.end();
    } catch (importError) { if (updateWin) { updateWin.webContents.send('update-info', { status: 'error', message: 'Failed to load modules.' }); } }
});

// החלף את המאזין הקיים של 'update-not-available' בזה:
autoUpdater.on('update-not-available', (info) => {
    if (updateWin) {
        updateWin.webContents.send('update-info', { status: 'up-to-date' });
    }
    sendUpdateStatus('up-to-date'); // שלח גם להגדרות, ליתר ביטחון
});

// החלף את המאזין הקיים של 'error' בזה:
autoUpdater.on('error', (err) => {
    if (updateWin) {
        updateWin.webContents.send('update-info', { status: 'error', message: err.message });
    }
    sendUpdateStatus('error', { message: err.message });
});
autoUpdater.on('download-progress', (progressObj) => {
  sendUpdateStatus('downloading', { percent: Math.round(progressObj.percent) });
});

autoUpdater.on('update-downloaded', () => {
  sendUpdateStatus('downloaded');
});



// ================================================================= //
// IPC Event Handlers
// ================================================================= //
ipcMain.on('open-download-page', () => {
  const repoUrl = `https://github.com/tarunerror/PerplexityDesk/releases/latest`;
  shell.openExternal(repoUrl);
  // סגור את חלון העדכון לאחר פתיחת הדפדפן
  if (updateWin) {
    updateWin.close();
  }
});

ipcMain.on('close-update-window', () => {
  if (updateWin) {
    updateWin.close();
  }
});
ipcMain.on('start-download-update', () => {
  const parentWindow = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
  if (updateWin) {
    updateWin.close();
  }
  if (downloadWin) {
    downloadWin.focus();
  } else {
    downloadWin = new BrowserWindow({
      width: 360,
      height: 180,
      frame: false,
      resizable: false,
      parent: parentWindow,
      modal: true,
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
      }
    });
    downloadWin.loadFile('download-progress.html');
    downloadWin.on('closed', () => {
      downloadWin = null;
    });
  }
  autoUpdater.downloadUpdate();
});
ipcMain.on('close-notification-window', () => {
  if (notificationWin) {
    notificationWin.close();
  }
});

ipcMain.on('close-personal-message-window', () => {
  if (personalMessageWin) {
    personalMessageWin.close();
  }
});
ipcMain.on('close-download-window', () => {
  if (downloadWin) {
    downloadWin.close();
  }
});
ipcMain.on('request-last-notification', async (event) => {
  const senderWebContents = event.sender;
  if (!senderWebContents || senderWebContents.isDestroyed()) return;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 15000);

  try {
    const response = await fetch('https://latex-v25b.onrender.com/latest-messages', {
      cache: 'no-cache',
      signal: controller.signal
    });
    clearTimeout(timeoutId);
    
    if (!response.ok && response.status !== 404) throw new Error(`Server error: ${response.status}`);
    const messages = response.status === 404 ? [] : await response.json();
    
    if (messages.length > 0) {
      // When explicitly requesting, we always treat it as 'found' to show the content.
      senderWebContents.send('notification-data', { status: 'found', content: messages });
    } else {
      senderWebContents.send('notification-data', { status: 'no-messages-ever' });
    }
  } catch (error) {
    clearTimeout(timeoutId);
    console.error('Failed to fetch last notification:', error.message);
    let errorMessage = error.name === 'AbortError' ? 'The request timed out.' : error.message;
    if (!senderWebContents.isDestroyed()) {
      senderWebContents.send('notification-data', { status: 'error', message: errorMessage });
    }
  }
});
ipcMain.on('install-update-now', () => {
  autoUpdater.quitAndInstall();
});
ipcMain.on('open-new-window', () => {
  createWindow();
});
ipcMain.on('export-chat', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const view = win ? win.getBrowserView() : null;
  if (!view) return;
  let cssKey;
  try {
    const title = await view.webContents.executeJavaScript(`(() => {
      const t = document.querySelector('.conversation.selected .conversation-title') ||
                document.querySelector('li.active a.prompt-link');
      return t ? t.textContent.trim() : (document.title || 'chat');
    })();`);

    const { filePath } = await dialog.showSaveDialog(win, {
      title: 'Export Chat',
      defaultPath: `${(title || 'chat').trim()}.pdf`,
      filters: [{ name: 'PDF', extensions: ['pdf'] }]
    });
    if (!filePath) return;

    const css = `
      nav, aside, header, footer,
      [data-test-id="bard-sidenav-container"],
      [data-test-id="new-chat-button"],
      [data-test-id="referral-label"],
      [data-test-id="bard-mode-switcher"],
      [data-test-id="thinking-toggle"],
      form, textarea, input { display: none !important; }
    `;
    cssKey = await view.webContents.insertCSS(css);

    const pdfData = await view.webContents.printToPDF({ printBackground: true });
    fs.writeFileSync(filePath, pdfData);
  } catch (err) {
    console.error('Failed to export chat:', err);
  } finally {
    if (cssKey) {
      try { await view.webContents.removeInsertedCSS(cssKey); } catch (_) {}
    }
  }
});
ipcMain.on('onboarding-complete', (event) => {
  settings.onboardingShown = true;
  saveSettings(settings);
  
  const senderWindow = BrowserWindow.fromWebContents(event.sender);
  
  if (senderWindow && !senderWindow.isDestroyed()) {
    const existingView = detachedViews.get(senderWindow);
    
    if (existingView) {
      // Fix: Reload the top bar before restoring the view
      senderWindow.loadFile('drag.html').then(() => {
        // After the bar is loaded, restore the Gemini view
        senderWindow.setBrowserView(existingView);
        const bounds = senderWindow.getBounds();
        existingView.setBounds({ x: 0, y: 30, width: bounds.width, height: bounds.height - 30 });
// Replace the sendCurrentTitle function in the onboarding-complete handler
const sendCurrentTitle = async () => {
  try {
    const title = await existingView.webContents.executeJavaScript(`
      (function() {
        try {
          // Simple helper function
          const text = el => el ? (el.textContent || el.innerText || '').trim() : '';
          
          // Try multiple selector strategies
          const selectors = [
            '.conversation.selected .conversation-title',
            'li.active a.prompt-link',
            '[data-test-id="conversation-title"]',
            'h1.conversation-title', 
            '.conversation-title',
            '.chat-title'
          ];
          
          for (const selector of selectors) {
            const el = document.querySelector(selector);
            if (el) {
              const t = text(el);
              if (t && t !== 'Perplexity' && t !== 'New Chat') return t;
            }
          }
          
          return document.title || 'New Chat';
        } catch (e) {
          return 'New Chat';
        }
      })();
    `, true);
    
    if (!senderWindow.isDestroyed()) {
      senderWindow.webContents.send('update-title', title || 'New Chat');
    }
  } catch (e) {
    console.log('Safe title extraction fallback activated');
    if (!senderWindow.isDestroyed()) {
      senderWindow.webContents.send('update-title', 'New Chat');
    }
  }
};

// קרא מייד, וגם כשלדף ישתנה ה־SPA
sendCurrentTitle();
existingView.webContents.once('did-finish-load', sendCurrentTitle);
existingView.webContents.on('did-navigate-in-page', sendCurrentTitle);

        detachedViews.delete(senderWindow);
      }).catch(err => console.error('Failed to reload drag.html:', err));
    } else {
      // On first launch, load normally
      loadPerplexity(senderWindow);
    }
  }
});
ipcMain.on('canvas-state-changed', (event, isCanvasVisible) => {
    const senderWebContents = event.sender;

    for (const window of BrowserWindow.getAllWindows()) {
        if (window.isDestroyed()) continue;

        const view = window.getBrowserView();
        
        if ((view && view.webContents.id === senderWebContents.id) || 
            (window.webContents.id === senderWebContents.id)) {
            
            setCanvasMode(isCanvasVisible, window);
            return;
        }
    }
    console.warn(`Could not find a window associated with the 'canvas-state-changed' event.`);
});

ipcMain.on('update-title', (event, title) => {
    const senderWebContents = event.sender;
    const allWindows = BrowserWindow.getAllWindows();

    for (const window of allWindows) {
        const view = window.getBrowserView();
        if (view && view.webContents.id === senderWebContents.id) {
            if (!window.isDestroyed()) {
                window.webContents.send('update-title', title);
            }
            break; 
        }
    }
});

ipcMain.on('show-confirm-reset', () => {
  if (confirmWin) return;
  confirmWin = new BrowserWindow({
    width: 340, height: 180, resizable: false, frame: false,
    parent: settingsWin, modal: true, show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
    }
  });
  confirmWin.loadFile('confirm-reset.html');
  confirmWin.once('ready-to-show', () => confirmWin.show());
  confirmWin.on('closed', () => confirmWin = null);
});

// 2. Cancel the reset action
ipcMain.on('cancel-reset-action', () => {
  if (confirmWin) confirmWin.close();
});

// 3. Confirm and execute the reset
ipcMain.on('confirm-reset-action', () => {
  if (confirmWin) confirmWin.close();

  // The reset logic itself
  if (fs.existsSync(settingsPath)) fs.unlinkSync(settingsPath);
  settings = JSON.parse(JSON.stringify(defaultSettings));
  registerShortcuts();
  setAutoLaunch(settings.autoStart);
  BrowserWindow.getAllWindows().forEach(w => {
    if (!w.isDestroyed()) {
        w.setAlwaysOnTop(settings.alwaysOnTop);
        w.webContents.send('settings-updated', settings);
    }
  });
  console.log('All settings have been reset to default.');
});

ipcMain.handle('get-settings', async () => {
    return getSettings();
});

ipcMain.handle('request-current-title', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const view = win ? win.getBrowserView() : null;
    if (!view || view.webContents.isDestroyed()) {
        return 'New Chat'; // Return a default value if view is not available
    }

    try {
        const title = await view.webContents.executeJavaScript(`
            (() => {
                const el = document.querySelector('.conversation.selected .conversation-title') ||
                           document.querySelector('li.active a.prompt-link');
                return el ? el.textContent.trim() : document.title;
            })();
        `);
        return title || 'New Chat';
    } catch (error) {
        console.error('Failed to get current title:', error);
        return 'New Chat'; // Fallback on error
    }
});


ipcMain.on('update-setting', (event, key, value) => {
    // **Fix:** We don't call getSettings() again.
    // We directly modify the global settings object that exists in memory.

    if (key.startsWith('shortcuts.')) {
        const subKey = key.split('.')[1];
        settings.shortcuts[subKey] = value; // Update the global object
    } else {
        settings[key] = value; // Update the global object
    }

    saveSettings(settings); // Save the updated global object

    // Apply settings immediately
    if (key === 'alwaysOnTop') {
        BrowserWindow.getAllWindows().forEach(w => {
            if (!w.isDestroyed()) {
                w.setAlwaysOnTop(value);
            }
        });
    }
    if (key === 'showInTaskbar') {
        BrowserWindow.getAllWindows().forEach(w => {
            // Do not change this setting for the personal message window
            if (!w.isDestroyed() && w !== personalMessageWin) {
                w.setSkipTaskbar(!value);
            }
        });
    }
    if (key === 'autoStart') {
        setAutoLaunch(value);
    }
    if (key === 'autoCheckNotifications') {
    scheduleNotificationCheck(); // עדכן את הטיימר
    }
    if (key.startsWith('shortcuts.') || key === 'shortcutsGlobal') {
        registerShortcuts(); // This function will now use the updated settings
    }
    
    if (key === 'language') {
        // Instead of reloading, just notify windows of the change.
        // The renderer process will handle re-applying translations.
        broadcastToAllWebContents('language-changed', value);
    }

    // Broadcast the updated settings to all web contents (windows and views)
    broadcastToAllWebContents('settings-updated', settings);
});

ipcMain.on('open-settings-window', (event) => { // Added the event word
  if (settingsWin) {
    settingsWin.focus();
    return;
  }

  // Identify the window from which the request was sent
  const parentWindow = BrowserWindow.fromWebContents(event.sender);

  settingsWin = new BrowserWindow({
    width: 450,
    height: 580,
    resizable: false,
    frame: false,
    parent: parentWindow, // Use the correct parent window
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
    }
  });

  settingsWin.loadFile('settings.html');

  settingsWin.once('ready-to-show', () => {
    settingsWin.show();
  });

  settingsWin.on('closed', () => {
    settingsWin = null;
  });
});
