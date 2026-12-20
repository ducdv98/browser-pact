const frame = document.createElement('iframe');
frame.id = 'extension-frame';
frame.src = chrome.runtime.getURL('frame.html');
frame.title = 'Foreign extension frame';
document.body.append(frame);
document.documentElement.dataset.extensionFrameInjected = 'true';
