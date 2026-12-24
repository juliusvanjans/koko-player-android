/**
 * Spatial D-Pad Remote Navigation for Android TV, Fire TV, & Desktop Keyboards
 * Handles Up, Down, Left, Right, Enter/OK, and Back/ESC buttons.
 */

(function () {
  const FOCUS_SELECTOR = ".tv-focusable:not([style*='display: none'])";
  let currentFocusedElement = null;

  function initRemoteNavigation() {
    window.addEventListener("keydown", handleKeyDown);
    
    const observer = new MutationObserver(() => {
      syncFocus();
    });

    observer.observe(document.body, {
      attributes: true,
      subtree: true,
      attributeFilter: ["class", "style"]
    });

    setTimeout(syncFocus, 300);
  }

  function pickDefaultFocus(activeView) {
    if (!activeView) return null;
    if (activeView.id === "view-dashboard") {
      const liveCard = activeView.querySelector("#card-live");
      if (liveCard && liveCard.offsetParent !== null) return liveCard;
    }
    if (activeView.id === "modal-movie-detail") {
      const playBtn = activeView.querySelector("#btn-play-movie");
      if (playBtn && playBtn.offsetParent !== null) return playBtn;
    }
    if (activeView.id === "modal-series-detail") {
      const epOrTab = activeView.querySelector("#series-episodes-list .tv-focusable, #series-seasons-tabs .tv-focusable");
      if (epOrTab && epOrTab.offsetParent !== null) return epOrTab;
    }
    const focusables = Array.from(activeView.querySelectorAll(FOCUS_SELECTOR)).filter(
      el => el.offsetParent !== null && !el.classList.contains("modal-close")
    );
    if (focusables.length === 0) {
      const fallback = Array.from(activeView.querySelectorAll(FOCUS_SELECTOR)).filter(el => el.offsetParent !== null);
      return fallback[0] || null;
    }
    focusables.sort((a, b) => {
      const ta = parseInt(a.getAttribute("tabindex") || "0", 10);
      const tb = parseInt(b.getAttribute("tabindex") || "0", 10);
      if (ta > 0 && tb > 0) return ta - tb;
      if (ta > 0) return -1;
      if (tb > 0) return 1;
      return 0;
    });
    return focusables[0];
  }

  function getActiveFocusRoot() {
    const overlays = Array.from(document.querySelectorAll(".player-overlay, .modal-backdrop")).filter(
      el => el.style.display !== "none" && el.offsetParent !== null
    );
    if (overlays.length > 0) {
      return overlays[overlays.length - 1];
    }
    return document.querySelector(".view-screen.active");
  }

  function syncFocus() {
    const activeView = getActiveFocusRoot();
    if (!activeView) return;

    if (currentFocusedElement && activeView.contains(currentFocusedElement) && currentFocusedElement.offsetParent !== null) {
      return;
    }

    if (!document.activeElement || !document.activeElement.classList.contains("tv-focusable") || !activeView.contains(document.activeElement) || document.activeElement.offsetParent === null) {
      const firstFocusable = pickDefaultFocus(activeView);
      if (firstFocusable) {
        setFocus(firstFocusable);
      }
    } else {
      currentFocusedElement = document.activeElement;
    }
  }

  function setFocus(element) {
    if (!element) return;
    if (element === currentFocusedElement && element.classList.contains("tv-focused")) {
      return;
    }
    if (currentFocusedElement && currentFocusedElement !== element) {
      currentFocusedElement.classList.remove("tv-focused");
    }
    if (element.tabIndex < 0) {
      element.setAttribute("tabindex", "0");
    }
    currentFocusedElement = element;
    element.classList.add("tv-focused");
    element.focus({ preventScroll: true });
    element.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });
  }

  function handleKeyDown(e) {
    const key = e.key;

    // Handle Back / Escape button
    if (key === "Escape" || key === "Backspace" || e.keyCode === 4) {
      if (e.target && e.target.tagName === "INPUT" && key === "Backspace") {
        return;
      }
      e.preventDefault();
      handleBackAction();
      return;
    }

    // Directional keys
    if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(key)) {
      if (e.target && e.target.tagName === "INPUT" && ["ArrowLeft", "ArrowRight"].includes(key)) {
        return;
      }
      e.preventDefault();
      navigateSpatial(key);
      return;
    }

    // Enter / OK / D-Pad Center button
    if (key === "Enter" || key === "Select" || e.keyCode === 13 || e.keyCode === 23) {
      if (currentFocusedElement) {
        const tag = (currentFocusedElement.tagName || "").toUpperCase();
        if (e.target !== currentFocusedElement || (tag !== "BUTTON" && tag !== "A" && tag !== "INPUT" && tag !== "SELECT")) {
          e.preventDefault();
          currentFocusedElement.click();
        }
      }
    }
  }

  function handleBackAction() {
    const liveView = document.getElementById("view-live");
    if (liveView && liveView.classList.contains("live-fullscreen")) {
      liveView.classList.remove("live-fullscreen");
      syncFocus();
      return;
    }

    const fsBox = document.querySelector(".koko-fullscreen-box");
    if (fsBox) {
      fsBox.classList.remove("koko-fullscreen-box");
      syncFocus();
      return;
    }

    const subModal = document.getElementById("modal-subtitles");
    if (subModal && subModal.style.display !== "none") {
      if (typeof window.closeSubtitleModal === "function") {
        window.closeSubtitleModal();
      }
      return;
    }

    const cinemaOverlay = document.getElementById("modal-cinema-player");
    if (cinemaOverlay && cinemaOverlay.style.display !== "none") {
      if (typeof window.closeCinemaPlayer === "function") {
        window.closeCinemaPlayer();
      }
      return;
    }

    const openModals = document.querySelectorAll(".modal-backdrop:not([style*='display: none'])");
    if (openModals.length > 0) {
      openModals.forEach(m => m.style.display = "none");
      syncFocus();
      return;
    }

    const globalPanel = document.getElementById("global-search-panel");
    if (globalPanel && globalPanel.style.display !== "none" && typeof window.clearGlobalSearch === "function") {
      window.clearGlobalSearch();
      return;
    }

    const activeSubView = document.querySelector("#view-live.active, #view-movies.active, #view-series.active");
    if (activeSubView && typeof window.returnToDashboard === "function") {
      window.returnToDashboard();
    }
  }

  function navigateSpatial(direction) {
    const current = document.activeElement && document.activeElement.classList.contains("tv-focusable")
      ? document.activeElement
      : currentFocusedElement;

    if (!current) {
      syncFocus();
      return;
    }

    const currentRect = current.getBoundingClientRect();
    const activeContainer = getActiveFocusRoot() || document.body;
    if (!activeContainer.contains(current)) {
      const def = pickDefaultFocus(activeContainer);
      if (def) setFocus(def);
      return;
    }
    const candidates = Array.from(activeContainer.querySelectorAll(FOCUS_SELECTOR)).filter(el => {
      if (el === current || el.offsetParent === null) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });

    if (candidates.length === 0) return;

    let bestCandidate = null;
    let minDistance = Infinity;

    for (const candidate of candidates) {
      const candRect = candidate.getBoundingClientRect();

      let isEligible = false;
      if (direction === "ArrowUp" && candRect.bottom <= currentRect.top + 10) isEligible = true;
      if (direction === "ArrowDown" && candRect.top >= currentRect.bottom - 10) isEligible = true;
      if (direction === "ArrowLeft" && candRect.right <= currentRect.left + 10) isEligible = true;
      if (direction === "ArrowRight" && candRect.left >= currentRect.right - 10) isEligible = true;

      if (isEligible) {
        const currCenterX = currentRect.left + currentRect.width / 2;
        const currCenterY = currentRect.top + currentRect.height / 2;
        const candCenterX = candRect.left + candRect.width / 2;
        const candCenterY = candRect.top + candRect.height / 2;

        let deltaX = Math.abs(currCenterX - candCenterX);
        let deltaY = Math.abs(currCenterY - candCenterY);

        if (direction === "ArrowUp" || direction === "ArrowDown") {
          deltaX *= 2.0;
        } else {
          deltaY *= 2.0;
        }

        const dist = Math.sqrt(deltaX * deltaX + deltaY * deltaY);
        if (dist < minDistance) {
          minDistance = dist;
          bestCandidate = candidate;
        }
      }
    }

    if (bestCandidate) {
      setFocus(bestCandidate);
    }
  }

  function handleNativeKey(key) {
    if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(key)) {
      syncFocus();
      navigateSpatial(key);
      return true;
    }
    if (key === "Enter" || key === "Select") {
      syncFocus();
      const target = currentFocusedElement || (document.activeElement && document.activeElement.classList.contains("tv-focusable") ? document.activeElement : null);
      if (target) {
        const tag = (target.tagName || "").toUpperCase();
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
          target.focus();
        }
        target.click();
      }
      return true;
    }
    if (key === "Escape" || key === "Back") {
      handleBackAction();
      return true;
    }
    return false;
  }

  window.TVRemote = {
    setFocus,
    syncFocus,
    handleKey: handleNativeKey
  };

  document.addEventListener("DOMContentLoaded", initRemoteNavigation);
})();
