export interface DesktopSessionStatus {
  provider: 'disconnected';
}

export interface JarvisDesktop {
  getSessionStatus(): Promise<DesktopSessionStatus>;
}

declare global {
  interface Window {
    jarvisDesktop?: JarvisDesktop;
  }
}
