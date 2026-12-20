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

  function syncFocus() {
    const activeView = document.querySelector(".view-screen.active, .modal-backdrop[style*='display: flex']");
    if (!activeView) return;

    if (currentFocusedElement && activeView.contains(currentFocusedElement) && currentFocusedElement.offsetParent !== null) {
      return;
    }

    if (!document.activeElement || !document.activeElement.classList.contains("tv-focusable") || !activeView.contains(document.activeElement)) {
      const firstFocusable = activeView.querySelector(FOCUS_SELECTOR);
      if (firstFocusable) {
        setFocus(firstFocusable);
      }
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

    // Enter / OK button
    if (key === "Enter") {
      if (currentFocusedElement) {
        if (e.target !== currentFocusedElement) {
          e.preventDefault();
          currentFocusedElement.click();
        }
      }
    }
  }

  function handleBackAction() {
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
    const activeContainer = current.closest(".modal-backdrop") || current.closest(".view-screen.active") || document.body;
    const candidates = Array.from(activeContainer.querySelectorAll(FOCUS_SELECTOR)).filter(el => el !== current);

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

  window.TVRemote = {
    setFocus,
    syncFocus
  };

  document.addEventListener("DOMContentLoaded", initRemoteNavigation);
})();
