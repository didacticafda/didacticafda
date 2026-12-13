(() => {
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

    function attachTilt(el, maxDeg = 6, scale = 1.015) {
        if (!el || el.dataset.tiltBound === '1') return;
        el.dataset.tiltBound = '1';
        let rafId = 0;

        const onMove = e => {
            if (document.documentElement.classList.contains('editing') || reducedMotion.matches || window.innerWidth <= 992) return;
            const rect = el.getBoundingClientRect();
            const px = (e.clientX - rect.left) / rect.width;
            const py = (e.clientY - rect.top) / rect.height;
            const rotateX = (0.5 - py) * (maxDeg * 2);
            const rotateY = (px - 0.5) * (maxDeg * 2);
            if (rafId) cancelAnimationFrame(rafId);
            rafId = requestAnimationFrame(() => {
                el.style.transform = `perspective(1000px) rotateX(${rotateX.toFixed(2)}deg) rotateY(${rotateY.toFixed(2)}deg) scale3d(${scale}, ${scale}, ${scale})`;
                el.style.setProperty('--glare-x', (px * 100).toFixed(1) + '%');
                el.style.setProperty('--glare-y', (py * 100).toFixed(1) + '%');
            });
        };

        const onLeave = () => {
            if (rafId) cancelAnimationFrame(rafId);
            rafId = 0;
            el.style.transform = '';
            el.style.removeProperty('--glare-x');
            el.style.removeProperty('--glare-y');
        };

        el.addEventListener('mousemove', onMove, { passive: true });
        el.addEventListener('mouseleave', onLeave, { passive: true });
    }

    document.querySelectorAll('.tilt-element').forEach(el => attachTilt(el, 6, 1.015));

    // Tilt nativo para tarjetas de vínculos
    window.initCardTilt = nodes => {
        if (reducedMotion.matches || window.innerWidth <= 768) return;
        nodes.forEach(card => attachTilt(card, 10, 1.03));
    };

    // Blobs de fondo optimizados con gradiente radial
    const container = document.getElementById('blobs-container');
    if (container && window.innerWidth > 768 && !reducedMotion.matches) {
        const colors = [
            'rgba(116,172,223,0.34)', 'rgba(46,96,145,0.45)', 'rgba(177,223,250,0.42)',
            'rgba(231,136,36,0.22)', 'rgba(222,74,152,0.26)', 'rgba(142,73,155,0.18)',
            'rgba(37,150,221,0.36)', 'rgba(28,136,197,0.3)'
        ];
        const blobs = [];
        const numBlobs = 14;
        const frag = document.createDocumentFragment();

        for (let i = 0; i < numBlobs; i++) {
            const blob = document.createElement('div');
            blob.className = 'blob-circle';
            const size = Math.floor(Math.random() * 280) + 220;
            const color = colors[i % colors.length];
            blob.style.width = `${size}px`;
            blob.style.height = `${size}px`;
            blob.style.top = `${Math.random() * 100}%`;
            blob.style.left = `${Math.random() * 75}%`;
            blob.style.background = `radial-gradient(circle, ${color} 0%, transparent 70%)`;
            frag.append(blob);
            blobs.push(blob);
        }
        container.append(frag);

        const animations = blobs.map(blob => {
            const moveX = (Math.random() - 0.6) * 320;
            const moveY = (Math.random() - 0.5) * 480;
            const duration = 12000 + Math.random() * 6000;
            return blob.animate(
                [{ translate: '0px 0px' }, { translate: `${moveX}px ${moveY}px` }, { translate: '0px 0px' }],
                { duration, iterations: Infinity, easing: 'ease-in-out' }
            );
        });

        let containerVisible = true;
        const syncBlobPlayback = () => {
            const shouldPause = document.hidden || !containerVisible || document.documentElement.classList.contains('editing');
            for (const anim of animations) {
                if (shouldPause) anim.pause();
                else anim.play();
            }
        };

        document.addEventListener('editingchange', syncBlobPlayback);
        document.addEventListener('visibilitychange', syncBlobPlayback);
        if ('IntersectionObserver' in window) {
            new IntersectionObserver(entries => {
                containerVisible = Boolean(entries[0]?.isIntersecting);
                syncBlobPlayback();
            }, { threshold: 0 }).observe(container);
        }

        let mouseRaf = 0;
        let lastX = 0;
        let lastY = 0;
        document.addEventListener('mousemove', e => {
            if (!containerVisible || document.documentElement.classList.contains('editing')) return;
            lastX = e.clientX / window.innerWidth - 0.5;
            lastY = e.clientY / window.innerHeight - 0.5;
            if (mouseRaf) return;
            mouseRaf = requestAnimationFrame(() => {
                mouseRaf = 0;
                for (let i = 0; i < blobs.length; i++) {
                    const factor = 18 + i * 2;
                    blobs[i].style.transform = `translate3d(${(lastX * factor).toFixed(1)}px, ${(lastY * factor).toFixed(1)}px, 0)`;
                }
            });
        }, { passive: true });
    }

    // Tema claro / oscuro
    function applyThemeAssets(tema) {
        const logo = document.getElementById('logo-navbar');
        if (logo) logo.src = tema === 'dark' ? 'img/logodark.svg' : 'img/logod.svg';
        const btnTema = document.getElementById('btn-tema');
        if (btnTema) {
            btnTema.innerHTML = tema === 'dark' ? '<i class="fa-solid fa-sun" aria-hidden="true"></i>' : '<i class="fa-solid fa-moon" aria-hidden="true"></i>';
            btnTema.setAttribute('aria-label', tema === 'dark' ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro');
        }
    }

    const htmlElement = document.documentElement;
    const savedTheme = localStorage.getItem('tema-manual');
    const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    const initialTheme = savedTheme === 'dark' || (!savedTheme && prefersDark) ? 'dark' : 'light';
    htmlElement.setAttribute('data-theme', initialTheme);

    document.addEventListener('DOMContentLoaded', () => {
        applyThemeAssets(htmlElement.getAttribute('data-theme'));
        const navContainer = document.getElementById('navbar-container');
        if (navContainer) {
            const observer = new MutationObserver(() => {
                if (document.getElementById('logo-navbar') && document.getElementById('btn-tema')) {
                    applyThemeAssets(htmlElement.getAttribute('data-theme'));
                    observer.disconnect();
                }
            });
            observer.observe(navContainer, { childList: true, subtree: true });
        }
    });

    document.addEventListener('click', e => {
        const btnTema = e.target.closest('#btn-tema');
        if (!btnTema) return;
        e.preventDefault();
        const current = htmlElement.getAttribute('data-theme') || (prefersDark ? 'dark' : 'light');
        const next = current === 'dark' ? 'light' : 'dark';
        htmlElement.setAttribute('data-theme', next);
        localStorage.setItem('tema-manual', next);
        applyThemeAssets(next);
    });
})();
