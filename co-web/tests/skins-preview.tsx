import React from 'react';
import {createRoot} from 'react-dom/client';
import SkinSettings from '../src/SkinSettings';
import '../src/styles.css';
createRoot(document.getElementById('root')!).render(<main style={{padding:24}}><h1>Cordyceps</h1><SkinSettings/><div className="skin-grid"><div className="skin-card"><strong>Чаты</strong><span>Сегодня</span><button className="btn primary">Новый чат</button></div><div className="skin-card"><strong>Приложения</strong><span>Браузер · Почта · Календарь</span></div></div></main>);
