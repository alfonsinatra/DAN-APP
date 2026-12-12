// Idioma de la interfaz de DAN (por persona). Español por defecto.
// Traduce los textos fijos de la pantalla (botones, menús, estados) sin tocar el resto del código:
// un observador cambia cada texto que coincide exactamente con una entrada del diccionario.
// Lo que DAN dice lo escribe ya en el idioma de la persona (servidor); lo que sale a clientes y oficina sigue en español.
(function () {
  const IDIOMAS = {
    es: { nombre: "Español", bandera: "🇪🇸", voz: "es-ES" },
    uk: { nombre: "Українська", bandera: "🇺🇦", voz: "uk-UA" },
    ru: { nombre: "Русский", bandera: "🇷🇺", voz: "ru-RU" },
    ro: { nombre: "Română", bandera: "🇷🇴", voz: "ro-RO" },
    en: { nombre: "English", bandera: "🇬🇧", voz: "en-GB" },
  };
  // español: [ucraniano, ruso, rumano, inglés]
  const D = {
    "Hablar": ["Говорити", "Говорить", "Vorbește", "Talk"],
    "HABLAR": ["ГОВОРИТИ", "ГОВОРИТЬ", "VORBEȘTE", "TALK"],
    "Escribir": ["Написати", "Написать", "Scrie", "Write"],
    "Foto / PDF": ["Фото / PDF", "Фото / PDF", "Foto / PDF", "Photo / PDF"],
    "Parte": ["Звіт", "Отчёт", "Raport", "Report"],
    "Más": ["Ще", "Ещё", "Mai mult", "More"],
    "Averías": ["Аварії", "Аварии", "Avarii", "Faults"],
    "Mi día": ["Мій день", "Мой день", "Ziua mea", "My day"],
    "MI DÍA": ["МІЙ ДЕНЬ", "МОЙ ДЕНЬ", "ZIUA MEA", "MY DAY"],
    "AVERÍAS": ["АВАРІЇ", "АВАРИИ", "AVARII", "FAULTS"],
    "Fichar": ["Відмітитися", "Отметиться", "Pontaj", "Clock in/out"],
    "Gastos": ["Витрати", "Расходы", "Cheltuieli", "Expenses"],
    "💶 Gastos": ["💶 Витрати", "💶 Расходы", "💶 Cheltuieli", "💶 Expenses"],
    "Mis tickets y lo que me debe la empresa": ["Мої чеки і скільки мені винна фірма", "Мои чеки и сколько мне должна фирма", "Bonurile mele și cât îmi datorează firma", "My receipts and what the company owes me"],
    "La empresa te debe": ["Фірма тобі винна", "Фирма тебе должна", "Firma îți datorează", "The company owes you"],
    "📷 Subir ticket": ["📷 Завантажити чек", "📷 Загрузить чек", "📷 Încarcă bonul", "📷 Upload receipt"],
    "Mis tickets": ["Мої чеки", "Мои чеки", "Bonurile mele", "My receipts"],
    "Aún no has subido ningún ticket.": ["Ти ще не завантажив жодного чека.", "Ты ещё не загрузил ни одного чека.", "Încă nu ai încărcat niciun bon.", "You haven't uploaded any receipts yet."],
    "¿Quién lo pagó?": ["Хто платив?", "Кто платил?", "Cine a plătit?", "Who paid?"],
    "Guardar ticket": ["Зберегти чек", "Сохранить чек", "Salvează bonul", "Save receipt"],
    "Lo mío": ["Моє", "Моё", "Ale mele", "Mine"],
    "Devoluciones": ["Повернення", "Возвраты", "Rambursări", "Refunds"],
    "💳 Pagado con su dinero": ["💳 Оплачено своїми грошима", "💳 Оплачено своими деньгами", "💳 Plătit din banii proprii", "💳 Paid with own money"],
    "🏢 Pagado por la empresa": ["🏢 Оплатила фірма", "🏢 Оплатила фирма", "🏢 Plătit de firmă", "🏢 Paid by the company"],
    "Mis vacaciones": ["Моя відпустка", "Мой отпуск", "Concediul meu", "My holidays"],
    "Mi portal": ["Мій портал", "Мой портал", "Portalul meu", "My portal"],
    "Conducción": ["За кермом", "За рулём", "La volan", "Driving"],
    "Carolina": ["Кароліна", "Каролина", "Carolina", "Carolina"],
    "⚙️ Personalizar mi barra": ["⚙️ Налаштувати мою панель", "⚙️ Настроить мою панель", "⚙️ Personalizează bara", "⚙️ Customise my bar"],
    "🌐 Idioma": ["🌐 Мова", "🌐 Язык", "🌐 Limba", "🌐 Language"],
    "⚙️ Mi barra": ["⚙️ Моя панель", "⚙️ Моя панель", "⚙️ Bara mea", "⚙️ My bar"],
    "Guardar": ["Зберегти", "Сохранить", "Salvează", "Save"],
    "La de mi perfil": ["Як у моєму профілі", "Как в моём профиле", "Cea a profilului meu", "My profile's default"],
    "Cancelar": ["Скасувати", "Отмена", "Anulează", "Cancel"],
    "Cerrar": ["Закрити", "Закрыть", "Închide", "Close"],
    "Enviar": ["Надіслати", "Отправить", "Trimite", "Send"],
    "Borrar": ["Стерти", "Стереть", "Șterge", "Clear"],
    "Cargando…": ["Завантаження…", "Загрузка…", "Se încarcă…", "Loading…"],
    "Corregir": ["Виправити", "Исправить", "Corectează", "Correct"],
    "✔ Sí, enviar": ["✔ Так, надіслати", "✔ Да, отправить", "✔ Da, trimite", "✔ Yes, send"],
    "⏹ Callar a DAN": ["⏹ Зупинити DAN", "⏹ Остановить DAN", "⏹ Oprește-l pe DAN", "⏹ Stop DAN"],
    "Escribe tu consulta…": ["Напишіть запитання…", "Напишите вопрос…", "Scrie întrebarea…", "Type your question…"],
    "Tu código de técnico": ["Ваш код техніка", "Ваш код техника", "Codul tău de tehnician", "Your technician code"],
    "Entrar": ["Увійти", "Войти", "Intră", "Sign in"],
    "Salir": ["Вийти", "Выйти", "Ieși", "Sign out"],
    "Nueva conversación": ["Нова розмова", "Новый разговор", "Conversație nouă", "New conversation"],
    "Voz": ["Голос", "Голос", "Voce", "Voice"],
    "Voz activada": ["Голос увімкнено", "Голос включён", "Voce activată", "Voice on"],
    "SYSTEM ONLINE // EN ESPERA": ["SYSTEM ONLINE // ОЧІКУВАННЯ", "SYSTEM ONLINE // ОЖИДАНИЕ", "SYSTEM ONLINE // ÎN AȘTEPTARE", "SYSTEM ONLINE // STANDBY"],
    "ESCUCHANDO…": ["СЛУХАЮ…", "СЛУШАЮ…", "ASCULT…", "LISTENING…"],
    "PROCESANDO…": ["ОБРОБЛЯЮ…", "ОБРАБАТЫВАЮ…", "PROCESEZ…", "PROCESSING…"],
    "PENSANDO…": ["ДУМАЮ…", "ДУМАЮ…", "MĂ GÂNDESC…", "THINKING…"],
    "DAN HABLANDO": ["DAN ГОВОРИТЬ", "DAN ГОВОРИТ", "DAN VORBEȘTE", "DAN SPEAKING"],
    "ESCUCHANDO… (toca para parar)": ["СЛУХАЮ… (торкніться, щоб зупинити)", "СЛУШАЮ… (нажмите, чтобы остановить)", "ASCULT… (atinge pentru a opri)", "LISTENING… (tap to stop)"],
    "ESCUCHANDO… (pulsa Parar al terminar)": ["СЛУХАЮ… (натисніть «Стоп», коли закінчите)", "СЛУШАЮ… (нажмите «Стоп», когда закончите)", "ASCULT… (apasă Stop la final)", "LISTENING… (press Stop when done)"],
    "DAN HABLANDO… (toca para contestar)": ["DAN ГОВОРИТЬ… (торкніться, щоб відповісти)", "DAN ГОВОРИТ… (нажмите, чтобы ответить)", "DAN VORBEȘTE… (atinge pentru a răspunde)", "DAN SPEAKING… (tap to reply)"],
    "HABLANDO… (toca para callar)": ["ГОВОРЮ… (торкніться, щоб зупинити)", "ГОВОРЮ… (нажмите, чтобы остановить)", "VORBESC… (atinge pentru a opri)", "SPEAKING… (tap to stop)"],
    "HÁBLALE A DAN": ["ГОВОРІТЬ З DAN", "ГОВОРИТЕ С DAN", "VORBEȘTE CU DAN", "TALK TO DAN"],
    "🔧 Averías pendientes": ["🔧 Аварії в очікуванні", "🔧 Ожидающие аварии", "🔧 Avarii în așteptare", "🔧 Pending faults"],
    "Averías pendientes": ["Аварії в очікуванні", "Ожидающие аварии", "Avarii în așteptare", "Pending faults"],
    "🚗 Voy de camino": ["🚗 Я в дорозі", "🚗 Я в пути", "🚗 Sunt pe drum", "🚗 On my way"],
    "Ya no voy": ["Вже не їду", "Уже не еду", "Nu mai merg", "Not going"],
    "Di por ejemplo: «voy a la de Severo Ochoa», «anula la urgente, ya se la han arreglado» o «da de alta una avería».": ["Скажіть, наприклад: «їду на Severo Ochoa» або «створи аварію».", "Скажите, например: «еду на Severo Ochoa» или «создай аварию».", "Spune de exemplu: «merg la Severo Ochoa» sau «creează o avarie».", "Say for example: “I'm going to Severo Ochoa” or “create a fault”."],
    "🚐 MODO CONDUCCIÓN · MANOS LIBRES": ["🚐 РЕЖИМ ЗА КЕРМОМ · БЕЗ РУК", "🚐 РЕЖИМ ЗА РУЛЁМ · БЕЗ РУК", "🚐 MOD CONDUS · MÂINI LIBERE", "🚐 DRIVING MODE · HANDS-FREE"],
    "Salir del modo conducción": ["Вийти з режиму за кермом", "Выйти из режима за рулём", "Ieși din modul condus", "Exit driving mode"],
    "Di lo que necesites. Por ejemplo: «¿Qué averías hay pendientes?»": ["Скажіть, що потрібно. Наприклад: «Які аварії очікують?»", "Скажите, что нужно. Например: «Какие аварии ожидают?»", "Spune ce ai nevoie. De exemplu: «Ce avarii sunt în așteptare?»", "Say what you need. For example: “What faults are pending?”"],
    "📋 Parte de trabajo": ["📋 Звіт про роботу", "📋 Отчёт о работе", "📋 Raport de lucru", "📋 Work report"],
    "1. Fotos": ["1. Фото", "1. Фото", "1. Fotografii", "1. Photos"],
    "2. Firma del cliente": ["2. Підпис клієнта", "2. Подпись клиента", "2. Semnătura clientului", "2. Customer signature"],
    "(0 de mínimo 2)": ["(0 з мінімум 2)", "(0 из минимум 2)", "(0 din minim 2)", "(0 of at least 2)"],
    "Hacer foto o elegir de la galería": ["Зробити фото або вибрати з галереї", "Сделать фото или выбрать из галереи", "Fă o poză sau alege din galerie", "Take a photo or choose from gallery"],
    "Nombre de quien firma": ["Ім'я того, хто підписує", "Имя подписывающего", "Numele celui care semnează", "Name of signer"],
    "📱 Móvil del cliente (para la encuesta)": ["📱 Мобільний клієнта (для опитування)", "📱 Мобильный клиента (для опроса)", "📱 Mobilul clientului (pentru sondaj)", "📱 Customer mobile (for survey)"],
    "Enviar parte": ["Надіслати звіт", "Отправить отчёт", "Trimite raportul", "Send report"],
    "Quitar foto": ["Прибрати фото", "Убрать фото", "Elimină poza", "Remove photo"],
    "Suelta aquí la foto o el PDF para DAN": ["Перетягніть сюди фото або PDF для DAN", "Перетащите сюда фото или PDF для DAN", "Lasă aici poza sau PDF-ul pentru DAN", "Drop the photo or PDF here for DAN"],
    "👤 Portal del empleado": ["👤 Портал працівника", "👤 Портал сотрудника", "👤 Portalul angajatului", "👤 Employee portal"],
    "Portal del empleado": ["Портал працівника", "Портал сотрудника", "Portalul angajatului", "Employee portal"],
    "← Portal": ["← Портал", "← Портал", "← Portal", "← Portal"],
    "Mis fichajes": ["Мої відмітки", "Мои отметки", "Pontajele mele", "My clock-ins"],
    "Fichar, ver mis horas y mi registro mensual (PDF)": ["Відмітитися, мої години і місячний звіт (PDF)", "Отметиться, мои часы и месячный отчёт (PDF)", "Pontaj, orele mele și registrul lunar (PDF)", "Clock in/out, my hours and monthly record (PDF)"],
    "Vacaciones y permisos": ["Відпустки та відгули", "Отпуска и отгулы", "Concedii și învoiri", "Holidays and leave"],
    "🏖️ Vacaciones y permisos": ["🏖️ Відпустки та відгули", "🏖️ Отпуска и отгулы", "🏖️ Concedii și învoiri", "🏖️ Holidays and leave"],
    "Mis días, pedir vacaciones u horas, enviar justificantes y bajas": ["Мої дні, попросити відпустку чи години, надіслати довідки", "Мои дни, попросить отпуск или часы, отправить справки", "Zilele mele, cere concediu sau ore, trimite adeverințe", "My days, request holidays or hours, send sick notes"],
    "⏱️ Fichajes": ["⏱️ Відмітки", "⏱️ Отметки", "⏱️ Pontaje", "⏱️ Clock-ins"],
    "Lo mío": ["Моє", "Моё", "Ale mele", "Mine"],
    "📄 Mi registro (PDF)": ["📄 Мій облік (PDF)", "📄 Мой учёт (PDF)", "📄 Registrul meu (PDF)", "📄 My record (PDF)"],
    "Sin fichajes este mes.": ["Цього місяця відміток немає.", "В этом месяце отметок нет.", "Niciun pontaj luna aceasta.", "No clock-ins this month."],
    "＋ PEDIR DÍAS, HORAS O COMUNICAR UNA BAJA": ["＋ ПОПРОСИТИ ДНІ, ГОДИНИ АБО ПОВІДОМИТИ ПРО ЛІКАРНЯНИЙ", "＋ ПОПРОСИТЬ ДНИ, ЧАСЫ ИЛИ СООБЩИТЬ О БОЛЬНИЧНОМ", "＋ CERE ZILE, ORE SAU ANUNȚĂ CONCEDIU MEDICAL", "＋ REQUEST DAYS, HOURS OR REPORT SICK LEAVE"],
    "Vacaciones": ["Відпустка", "Отпуск", "Concediu", "Holidays"],
    "Asuntos propios": ["Особисті справи", "Личные дела", "Interese personale", "Personal days"],
    "Médico": ["Лікар", "Врач", "Medic", "Doctor"],
    "Baja médica": ["Лікарняний", "Больничный", "Concediu medical", "Sick leave"],
    "Permiso retribuido": ["Оплачуваний відгул", "Оплачиваемый отгул", "Învoire plătită", "Paid leave"],
    "Otro": ["Інше", "Другое", "Altul", "Other"],
    "pendiente": ["в очікуванні", "в ожидании", "în așteptare", "pending"],
    "aprobada": ["схвалено", "одобрено", "aprobată", "approved"],
    "denegada": ["відхилено", "отклонено", "respinsă", "denied"],
    "Pulsa": ["Натисніть", "Нажмите", "Apasă", "Press"],
    "o": ["або", "или", "sau", "or"],
    ", o usa los botones de abajo.": [" або кнопки внизу.", " или кнопки внизу.", " sau butoanele de jos.", " or the buttons below."],
    "Mis peticiones": ["Мої запити", "Мои запросы", "Cererile mele", "My requests"],
    "Todavía no has pedido nada.": ["Ви ще нічого не просили.", "Вы ещё ничего не просили.", "Încă nu ai cerut nimic.", "You haven't requested anything yet."],
    "DAN te hablará y te entenderá en tu idioma. Lo que se envía a clientes y a la oficina sigue en español.": ["DAN говоритиме і розумітиме вас вашою мовою. Те, що йде клієнтам і в офіс, залишається іспанською.", "DAN будет говорить и понимать вас на вашем языке. То, что уходит клиентам и в офис, остаётся на испанском.", "DAN îți va vorbi și te va înțelege în limba ta. Ce se trimite clienților și biroului rămâne în spaniolă.", "DAN will speak and understand you in your language. Anything sent to customers and the office stays in Spanish."],
    "Marca los iconos que quieres tener abajo y ordénalos con las flechas. El resto queda en «⋯ Más».": ["Позначте значки, які хочете бачити внизу, і впорядкуйте їх стрілками. Решта — в «⋯ Ще».", "Отметьте значки, которые хотите видеть внизу, и упорядочьте их стрелками. Остальное — в «⋯ Ещё».", "Bifează pictogramele pe care le vrei jos și ordonează-le cu săgețile. Restul rămân în «⋯ Mai mult».", "Tick the icons you want at the bottom and order them with the arrows. The rest stay in “⋯ More”."],
  };
  // Textos con datos dentro: [expresión, [uk, ru, ro, en]] ($1, $2… = los datos)
  const P = [
    [/^Hola, (.+)\. Soy DAN\.$/, ["Привіт, $1. Я DAN.", "Привет, $1. Я DAN.", "Salut, $1. Sunt DAN.", "Hi, $1. I'm DAN."]],
    [/^Mis días (\d{4})$/, ["Мої дні $1", "Мои дни $1", "Zilele mele $1", "My days $1"]],
    [/^de ([\d.,]+) · ([\d.,]+) disfrutados$/, ["з $1 · використано $2", "из $1 · использовано $2", "din $1 · $2 folosite", "of $1 · $2 taken"]],
  ];
  const PIDX = { uk: 0, ru: 1, ro: 2, en: 3 };
  let idioma = localStorage.getItem("dan_idioma") || "es";
  const tr = (s) => {
    if (idioma === "es" || s == null) return s; const k = String(s).trim(); if (!k) return s;
    const v = D[k]?.[PIDX[idioma]]; if (v) return String(s).replace(k, v);
    for (const [re, t] of P) if (re.test(k)) return String(s).replace(k, k.replace(re, t[PIDX[idioma]]));
    return s;
  };
  function traducirNodo(root) {
    if (idioma === "es" || !root) return;
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) { const t = tr(n.nodeValue); if (t !== n.nodeValue) n.nodeValue = t; }
    const els = root.querySelectorAll ? [root, ...root.querySelectorAll("[placeholder],[title],[aria-label]")] : [];
    for (const el of els) for (const a of ["placeholder", "title", "aria-label"]) { const v = el.getAttribute?.(a); if (v) { const t = tr(v); if (t !== v) el.setAttribute(a, t); } }
  }
  let obs = null;
  function arrancar() {
    document.documentElement.lang = idioma;
    if (idioma === "es") { obs?.disconnect(); return; }
    traducirNodo(document.body);
    obs?.disconnect();
    obs = new MutationObserver((ms) => {
      for (const m of ms) {
        if (m.type === "characterData") { const t = tr(m.target.nodeValue); if (t !== m.target.nodeValue) m.target.nodeValue = t; }
        else for (const n of m.addedNodes) n.nodeType === 3 ? (() => { const t = tr(n.nodeValue); if (t !== n.nodeValue) n.nodeValue = t; })() : traducirNodo(n);
      }
    });
    obs.observe(document.body, { childList: true, subtree: true, characterData: true });
  }
  window.DAN_I18N = {
    IDIOMAS, tr,
    get idioma() { return idioma; },
    get voz() { return IDIOMAS[idioma]?.voz || "es-ES"; },
    poner(i, recargar) { if (!IDIOMAS[i]) i = "es"; const cambia = i !== idioma; idioma = i; localStorage.setItem("dan_idioma", i); if (cambia && recargar) location.reload(); else arrancar(); },
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", arrancar); else arrancar();
})();
