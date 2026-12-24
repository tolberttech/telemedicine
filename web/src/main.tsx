import { render } from 'preact';
import { loadConfig, loadMe } from './api.ts';
import { App } from './app.tsx';
import './styles.css';

const root = document.getElementById('app')!;
void loadConfig();
void loadMe().finally(() => render(<App />, root));
if ('serviceWorker' in navigator && import.meta.env.PROD) addEventListener('load', () => void navigator.serviceWorker.register('/sw.js'));
