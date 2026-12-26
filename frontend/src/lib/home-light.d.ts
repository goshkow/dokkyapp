// движок сайта из mini_app/assets/home-light.js с освобождением контекста при уходе с экрана
export function createHomeLight(host: HTMLElement, options: {
  surface: HTMLElement;
  software?: boolean;
  place: (width: number, height: number) => {
    x: number; y: number; size: number; rise?: number; roam?: boolean;
  };
}): {
  play(after: (failed: boolean) => void): boolean;
  destroy(): void;
};
