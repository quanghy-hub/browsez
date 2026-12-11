        makeContainerDraggable(container, persistSettings) {
            if (container.dataset.extDragMounted === 'true') {
                return;
            }
            container.dataset.extDragMounted = 'true';
            floating.bindDragBehavior({
                target: container,
                threshold: 3,
                shouldStart: (event) => !event.target?.closest?.(`[${CONTROL_ATTRIBUTE}]`),
                getInitialPosition: () => {
                    const rect = container.getBoundingClientRect();
                    return { left: rect.left, top: rect.top };
                },
                onMove: ({ event, deltaX, deltaY, origin }) => {
                    if (window.getSelection()?.toString()) {
                        return;
                    }
                    event.preventDefault();
                    // Luôn đặt theo cạnh trái/trên: vị trí lưu lại khôi phục đúng chỗ, không lật hay giật nửa khung.
                    const nextLeft = Math.max(0, Math.min(origin.left + deltaX, window.innerWidth - container.offsetWidth));
                    const nextTop = Math.max(0, Math.min(origin.top + deltaY, window.innerHeight - container.offsetHeight));
                    container.classList.add('yt-sub-dragging');
                    Object.assign(container.style, {
                        left: `${nextLeft}px`,
                        right: 'auto',
                        top: `${nextTop}px`,
                        bottom: 'auto',
                        transform: 'none'
                    });
                    container.dataset.dragLeft = String(nextLeft);
                    container.dataset.dragTop = String(nextTop);
                },
                onDragEnd: () => {
                    container.classList.remove('yt-sub-dragging');
                    if (container.dataset.dragLeft && container.dataset.dragTop) {
                        persistSettings({
                            containerPosition: {
                                x: `${container.dataset.dragLeft}px`,
                                y: `${container.dataset.dragTop}px`
                            },
                            containerAlignment: 'left',
                            // Đã kéo tay: giữ đúng chỗ người dùng đặt, không bám theo player nữa.
                            containerPinned: true
                        }).catch(() => {});
                    }
                }
            });
        }
    };
})();
