import { render } from 'preact';
import { Admin } from './pages/Admin.tsx';
import { Home } from './pages/Home.tsx';
import { Screen } from './pages/Screen.tsx';
import './styles.css';
import './styles/app.css';
import './styles/login.css';
import './styles/peer.css';
import './styles/placement.css';
import './styles/mentor.css';
import './styles/admin-scores.css';
import './styles/admin-extra.css';
import './styles/console.css';
import './styles/envelope.css';

// 三個頁面各有自己的 HTML（index.html、screen/index.html、admin/index.html），
// 這樣放在 GitHub Pages 的任何子路徑下都能直接開。
function App() {
  const page = document.body.dataset.page;
  if (page === 'screen') return <Screen />;
  if (page === 'admin') return <Admin />;
  return <Home />;
}

render(<App />, document.getElementById('app')!);
