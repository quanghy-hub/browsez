window.Reel = window.Reel || {};

// Styles for the download modal. The modal lives in a closed shadow root (so
// the page cannot read or drive its controls), which page/content CSS cannot
// reach; the rules are therefore injected into the shadow root from here.
Reel.MODAL_CSS = `
:host {
  all: initial;
}

#tenzaa-download-modal-overlay {
  align-items: center;
  animation: tenzaa-fade-in 0.2s ease-out;
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  background: rgba(0, 0, 0, 0.65);
  bottom: 0;
  display: flex;
  font-family:
    -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial,
    sans-serif;
  justify-content: center;
  left: 0;
  position: fixed;
  right: 0;
  top: 0;
  z-index: 2147483640 !important;
}

#tenzaa-download-modal {
  animation: tenzaa-slide-up 0.25s cubic-bezier(0.16, 1, 0.3, 1);
  backdrop-filter: blur(25px) !important;
  -webkit-backdrop-filter: blur(25px) !important;
  background: rgba(28, 28, 30, 0.85) !important;
  border: 1px solid rgba(255, 255, 255, 0.15) !important;
  border-radius: 20px;
  box-shadow: 0 20px 50px rgba(0, 0, 0, 0.7) !important;
  color: #fff !important;
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 24px;
  width: 440px;
}

@keyframes tenzaa-fade-in {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}

@keyframes tenzaa-slide-up {
  from {
    opacity: 0;
    transform: translateY(15px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.tenzaa-header {
  align-items: center;
  display: flex;
  gap: 14px;
}

.tenzaa-thumb {
  background: #000;
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 10px;
  height: 75px;
  object-fit: cover;
  width: 120px;
}

.tenzaa-meta-info,
.tenzaa-field {
  display: flex;
  flex-direction: column;
}

.tenzaa-meta-info {
  flex: 1;
  gap: 4px;
  min-width: 0;
}

.tenzaa-field {
  gap: 6px;
}

.tenzaa-title {
  color: #fff;
  font-size: 15px;
  font-weight: 600;
  line-height: 1.4;
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tenzaa-duration {
  color: rgba(255, 255, 255, 0.5);
  font-size: 12px;
}

.tenzaa-platform-tag {
  align-self: flex-start;
  background: rgba(220, 38, 38, 0.2);
  border: 1px solid rgba(220, 38, 38, 0.3);
  border-radius: 4px;
  color: #f87171;
  font-size: 10px;
  font-weight: 700;
  padding: 2px 6px;
  text-transform: uppercase;
}

.tenzaa-field label,
.tenzaa-settings-grid label {
  color: rgba(255, 255, 255, 0.45);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.5px;
  text-transform: uppercase;
}

.tenzaa-select,
.tenzaa-input {
  background: rgba(45, 45, 48, 0.75) !important;
  border: 1px solid rgba(255, 255, 255, 0.12) !important;
  border-radius: 10px;
  color: #fff !important;
  font-size: 14px;
  outline: none;
}

.tenzaa-select {
  appearance: none;
  -webkit-appearance: none;
  background-image: url("data:image/svg+xml;charset=UTF-8,%3csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='white'%3e%3cpath d='M7 10l5 5 5-5z'/%3e%3c/svg%3e") !important;
  background-position: right 12px center !important;
  background-repeat: no-repeat !important;
  background-size: 18px !important;
  cursor: pointer;
  padding: 10px 36px 10px 14px;
}

.tenzaa-select:focus {
  border-color: rgba(220, 38, 38, 0.8) !important;
  box-shadow: 0 0 0 3px rgba(220, 38, 38, 0.2) !important;
}

.tenzaa-input {
  min-height: 40px;
  padding: 0 12px;
}

.tenzaa-media-hint {
  background: rgba(255, 255, 255, 0.06);
  border-radius: 8px;
  color: rgba(255, 255, 255, 0.62);
  font-size: 12px;
  line-height: 1.4;
  padding: 8px 10px;
  word-break: break-all;
}

.tenzaa-settings-grid {
  align-items: center;
  display: grid;
  gap: 10px;
  grid-template-columns: 1fr 96px;
}

.tenzaa-buttons {
  display: flex;
  gap: 12px;
  margin-top: 8px;
}

.tenzaa-btn-cancel,
.tenzaa-btn-stop,
.tenzaa-btn-download {
  border-radius: 10px;
  color: #fff !important;
  cursor: pointer;
  flex: 1;
  font-size: 14px;
  font-weight: 600;
  padding: 12px;
}

.tenzaa-btn-cancel,
.tenzaa-btn-stop {
  background: rgba(255, 255, 255, 0.08) !important;
  border: 1px solid rgba(255, 255, 255, 0.1) !important;
}

.tenzaa-btn-cancel:hover {
  background: rgba(255, 255, 255, 0.15) !important;
}

.tenzaa-btn-download {
  background: linear-gradient(135deg, #ef4444, #dc2626) !important;
  border: none !important;
  box-shadow: 0 4px 15px rgba(220, 38, 38, 0.4) !important;
  flex: 2;
  transition:
    transform 0.1s,
    box-shadow 0.2s,
    background 0.2s;
}

.tenzaa-btn-download:hover {
  box-shadow: 0 6px 20px rgba(220, 38, 38, 0.5) !important;
  transform: translateY(-1px);
}
`;
