import { createPlugin } from '@/utils';

const navStyle = `
.peard-nav-group {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin-right: 4px;
  -webkit-app-region: no-drag;
}
.peard-nav-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: rgba(255, 255, 255, 0.85);
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}
.peard-nav-btn:hover {
  background: rgba(255, 255, 255, 0.12);
  color: #fff;
}
.peard-nav-btn:active {
  background: rgba(255, 255, 255, 0.2);
}
`;

const createChevronButton = (
  title: string,
  pathD: string,
  onClick: () => void,
): HTMLButtonElement => {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'peard-nav-btn';
  btn.title = title;
  btn.setAttribute('aria-label', title);
  btn.addEventListener('click', onClick, { passive: true });

  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '22');
  svg.setAttribute('height', '22');
  svg.setAttribute('fill', 'currentColor');

  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', pathD);
  svg.appendChild(path);
  btn.appendChild(svg);

  return btn;
};

export default createPlugin({
  name: () => 'Navigation',
  description: () =>
    'Back and forward navigation buttons integrated into the top bar',
  restartNeeded: false,
  config: {
    enabled: true,
  },
  stylesheets: [navStyle],
  renderer: {
    buttonContainer: null as HTMLDivElement | null,
    start() {
      this.buttonContainer?.remove();

      const container = document.createElement('div');
      container.className = 'peard-nav-group';
      container.append(
        createChevronButton(
          'Go back',
          'M15.41 7.41 14 6l-6 6 6 6 1.41-1.41L10.83 12z',
          () => history.back(),
        ),
        createChevronButton(
          'Go forward',
          'M10 6 8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z',
          () => history.forward(),
        ),
      );

      this.buttonContainer = container;
      document.querySelector('#right-content')?.prepend(container);
    },
    stop() {
      this.buttonContainer?.remove();
      this.buttonContainer = null;
    },
  },
});
