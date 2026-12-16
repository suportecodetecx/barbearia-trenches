// Sistema de Calendario e Agendamento
let currentDate = new Date();
let selectedDate = null;
let selectedTime = null;
let allBookings = [];
let blockedDatesCache = [];   // cache dos bloqueios (data, intervalo ou mês)

// Horario de funcionamento (sera carregado do MongoDB)
// null = fechado. Domingo (0) nunca tem input no admin, entao fica sempre null.
let HORARIO_FUNCIONAMENTO = {
    0: null,     // Domingo - Fechado (não tem campo no admin)
    1: null,     // Segunda - FECHADO por padrão, mas sobrescrito pelo MongoDB
    2: { start: 9, end: 18.5 },   // Terca
    3: { start: 9, end: 18.5 },   // Quarta
    4: { start: 9, end: 18.5 },   // Quinta
    5: { start: 9, end: 18.5 },   // Sexta
    6: { start: 9, end: 18.5 }    // Sabado
};

// Só domingo é fixamente fechado (não existe campo no admin pra ele)
const DIAS_SEMPRE_FECHADOS = [0];

// Tempo de limpeza entre agendamentos (minutos)
const TEMPO_LIMPEZA = 5;

// Cache para servicos (vem do MongoDB)
let servicosCache = [];

// Cache para duracoes (construido a partir dos servicos)
let serviceDurations = {};

// Cache para horario de almoco
let almocoConfig = { inicio: '11:00', fim: '12:00', dias: [2, 3, 4, 5, 6] };

function formatDateStr(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function formatDateDisplay(date) {
    const dias = ['Domingo', 'Segunda', 'Terca', 'Quarta', 'Quinta', 'Sexta', 'Sabado'];
    return `${dias[date.getDay()]}, ${String(date.getDate()).padStart(2, '0')}/${String(date.getMonth() + 1).padStart(2, '0')}/${date.getFullYear()}`;
}

// Converter hora string para numero (ex: "09:00 - 20:00" ou "09h - 20h" ou "09hh - 19:00" -> { start: 9, end: 19 })
function parseHourRange(hourStr) {
    if (!hourStr || hourStr === 'FECHADO') return null;

    // Tentar formato padrão com ":" (09:00 - 20:00)
    let match = hourStr.match(/(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})/);

    if (match) {
        let startHour = parseInt(match[1]);
        const startMinute = parseInt(match[2]);
        let endHour = parseInt(match[3]);
        const endMinute = parseInt(match[4]);

        const start = startHour + (startMinute / 60);
        const end = endHour + (endMinute / 60);

        return { start, end };
    }

    // Se não achou, extrair todos os números da string (funciona para "09h - 19h", "09hh - 19:00", etc)
    const numeros = hourStr.match(/\d+/g);
    if (numeros && numeros.length >= 2) {
        let startHour = parseInt(numeros[0]);
        let endHour = parseInt(numeros[1]);
        console.log('🕐 Formato detectado:', startHour + 'h - ' + endHour + 'h');
        return { start: startHour, end: endHour };
    }

    console.warn('⚠️ Formato de horário não reconhecido:', hourStr);
    return null;
}

// Carregar horarios de funcionamento do backend
async function loadHorariosFuncionamento() {
    try {
        const response = await fetch('/api/settings');
        if (response.ok) {
            const settings = await response.json();
            if (settings.hours) {
                const diasMap = {
                    mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6
                };

                for (const [dia, valor] of Object.entries(settings.hours)) {
                    const diaNum = diasMap[dia];
                    if (diaNum === undefined) continue; // ignora chaves desconhecidas

                    if (valor && valor !== 'FECHADO') {
                        const range = parseHourRange(valor);
                        HORARIO_FUNCIONAMENTO[diaNum] = range || null;
                    } else {
                        HORARIO_FUNCIONAMENTO[diaNum] = null;
                    }
                }
                console.log('🕐 Horários de funcionamento carregados:', HORARIO_FUNCIONAMENTO);
            }
        }
    } catch (error) {
        console.error('Erro ao carregar horários:', error);
    }
}

// Carregar horario de almoco do backend
async function loadAlmocoConfig() {
    try {
        const response = await fetch('/api/settings');
        if (response.ok) {
            const settings = await response.json();
            if (settings.almoco) {
                almocoConfig = settings.almoco;
                console.log('🍽️ Horário de almoço carregado:', almocoConfig);
            }
        }
    } catch (error) {
        console.error('Erro ao carregar horário de almoço:', error);
    }
}

// Carrega as datas bloqueadas do MongoDB (data única, intervalo ou mês)
async function loadBlockedDates() {
    try {
        const response = await fetch('/api/settings');
        if (response.ok) {
            const settings = await response.json();
            blockedDatesCache = settings.blockedDates || [];
            console.log('🚫 Datas bloqueadas carregadas do MongoDB:', blockedDatesCache);
        }
    } catch (error) {
        console.error('Erro ao carregar datas bloqueadas:', error);
    }
}

// Verificar se um horario esta dentro do intervalo de almoco
function isAlmocoTime(dayOfWeek, hour, minute, duracaoServico = 0) {
    // Verificar se o dia tem almoco
    if (!almocoConfig.dias || !almocoConfig.dias.includes(dayOfWeek)) {
        return false;
    }

    // Converter horario atual para minutos
    const timeMinutes = hour * 60 + minute;

    // Converter inicio e fim do almoco para minutos
    const [inicioHour, inicioMinute] = (almocoConfig.inicio || '12:00').split(':').map(Number);
    const [fimHour, fimMinute] = (almocoConfig.fim || '13:00').split(':').map(Number);

    const inicioMinutes = inicioHour * 60 + inicioMinute;
    const fimMinutes = fimHour * 60 + fimMinute;

    // Se tem duracao de servico, verificar se o horario de INICIO ou o FIM cai no almoco
    if (duracaoServico > 0) {
        const endTimeMinutes = timeMinutes + duracaoServico;
        if ((timeMinutes >= inicioMinutes && timeMinutes < fimMinutes) ||
            (endTimeMinutes > inicioMinutes && endTimeMinutes <= fimMinutes)) {
            return true;
        }
        return false;
    }

    return timeMinutes >= inicioMinutes && timeMinutes < fimMinutes;
}

// Carregar servicos do backend (MongoDB)
async function loadServices() {
    try {
        const response = await fetch('/api/settings');
        if (response.ok) {
            const settings = await response.json();
            if (settings.services && settings.services.length > 0) {
                servicosCache = settings.services;
                serviceDurations = {};
                servicosCache.forEach(s => {
                    serviceDurations[s.name] = s.duration || 45;
                });
                updateServiceSelect();
                console.log('✅ Servicos carregados do MongoDB:', servicosCache.map(s => `${s.name}(${s.duration}min)`));
                return servicosCache;
            }
        }
    } catch (error) {
        console.error('Erro ao carregar servicos:', error);
    }

    servicosCache = [
        { name: 'Cabelo', price: 40, duration: 45, id: 'cabelo' },
        { name: 'Barba', price: 40, duration: 30, id: 'barba' },
        { name: 'Cabelo e Barba', price: 80, duration: 75, id: 'combo' },
        { name: 'Pacote Trenches', price: 125, duration: 90, id: 'pacote' }
    ];
    serviceDurations = {
        "Cabelo": 45,
        "Barba": 30,
        "Cabelo e Barba": 75,
        "Pacote Trenches": 90
    };
    updateServiceSelect();
    return servicosCache;
}

function updateServiceSelect() {
    const serviceSelect = document.getElementById('bookingService');
    if (!serviceSelect) return;

    const currentValue = serviceSelect.value;
    serviceSelect.innerHTML = servicosCache.map(s =>
        `<option value="${s.name}" data-duration="${s.duration}">${s.name} - R$${s.price}</option>`
    ).join('');

    if (currentValue && servicosCache.some(s => s.name === currentValue)) {
        serviceSelect.value = currentValue;
    }
}

function getServiceDuration(serviceName) {
    if (serviceDurations[serviceName]) {
        return serviceDurations[serviceName];
    }
    const service = servicosCache.find(s => s.name === serviceName);
    return service ? service.duration : 45;
}

function getSelectedServiceDuration() {
    const serviceName = getSelectedService();
    return getServiceDuration(serviceName);
}

function getBlockedDates() {
    return blockedDatesCache;
}

// ⬅️ ATUALIZADO: verifica data única, mês inteiro e intervalo
function isDateBlocked(date) {
    const dateStr = formatDateStr(date);          // "2026-12-20"
    const monthStr = dateStr.substring(0, 7);     // "2026-12"

    // 1. Data única exata
    if (blockedDatesCache.includes(dateStr)) return true;

    // 2. Mês inteiro
    if (blockedDatesCache.includes(monthStr)) return true;

    // 3. Intervalo (formato "YYYY-MM-DD|YYYY-MM-DD")
    for (const item of blockedDatesCache) {
        if (typeof item === 'string' && item.includes('|')) {
            const [inicio, fim] = item.split('|');
            if (dateStr >= inicio && dateStr <= fim) return true;
        }
    }

    return false;
}

// ⬅️ CORRIGIDO: usa HORARIO_FUNCIONAMENTO (vindo do MongoDB) em vez de lista fixa.
//    Domingo continua sempre fechado. Segunda só abre se o admin salvar um horário válido.
function isDateAvailable(date) {
    const dayOfWeek = date.getDay();

    // Domingo é sempre fechado (não tem campo no admin)
    if (DIAS_SEMPRE_FECHADOS.includes(dayOfWeek)) return false;

    // Se o dia não tem horário definido (FECHADO no admin), não está disponível
    if (!HORARIO_FUNCIONAMENTO[dayOfWeek]) return false;

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    if (date < today) return false;
    if (isDateBlocked(date)) return false;
    return true;
}

function getSelectedService() {
    const serviceSelect = document.getElementById('bookingService');
    return serviceSelect ? serviceSelect.value : 'Cabelo';
}

function getAvailableTimes(date, bookings) {
    const dayOfWeek = date.getDay();
    const horario = HORARIO_FUNCIONAMENTO[dayOfWeek];
    if (!horario) return [];

    const times = [];
    const dateStr = formatDateStr(date);
    const isToday = formatDateStr(date) === formatDateStr(new Date());
    const now = new Date();
    const currentHour = now.getHours();
    const currentMinute = now.getMinutes();

    const duracaoServico = getSelectedServiceDuration();
    const bookingsToday = bookings.filter(b => b.date === dateStr);

    const reservasEmMinutos = bookingsToday.map(booking => {
        const [hour, minute] = booking.time.split(':').map(Number);
        const duracao = getServiceDuration(booking.service);
        return {
            start: hour * 60 + minute,
            end: (hour * 60 + minute) + duracao
        };
    });

    // Converter horário de fechamento para minutos
    const expedienteEndMinutos = Math.floor(horario.end) * 60 + (horario.end % 1) * 60;
    // Converter horário de abertura para minutos
    const expedienteStartMinutos = Math.floor(horario.start) * 60 + (horario.start % 1) * 60;

    // Gerar horarios a cada 5 minutos
    for (let minutes = expedienteStartMinutos; minutes < expedienteEndMinutos; minutes += 5) {
        const hour = Math.floor(minutes / 60);
        const minute = minutes % 60;
        const timeStr = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;

        if (isToday) {
            const currentTimeMinutes = currentHour * 60 + currentMinute;
            if (minutes < currentTimeMinutes + 10) {
                continue;
            }
        }

        if (isAlmocoTime(dayOfWeek, hour, minute, 0)) {
            continue;
        }

        const endTimeMinutes = minutes + duracaoServico;
        if (endTimeMinutes > expedienteEndMinutos) {
            continue;
        }

        const endHour = Math.floor(endTimeMinutes / 60);
        const endMinute = endTimeMinutes % 60;
        if (isAlmocoTime(dayOfWeek, endHour, endMinute, 0)) {
            continue;
        }

        let hasConflict = false;
        for (const reserva of reservasEmMinutos) {
            if ((minutes < reserva.end + TEMPO_LIMPEZA) &&
                (endTimeMinutes > reserva.start - TEMPO_LIMPEZA)) {
                hasConflict = true;
                break;
            }
        }

        if (!hasConflict) {
            times.push(timeStr);
        }
    }

    return times;
}

async function loadAllBookings() {
    try {
        const response = await fetch('/api/bookings/all');
        if (response.ok) {
            allBookings = await response.json();
            console.log(`${allBookings.length} reservas carregadas`);
        } else {
            const saved = localStorage.getItem('allBookings');
            if (saved) allBookings = JSON.parse(saved);
        }
    } catch (error) {
        console.log('Erro ao carregar reservas:', error);
        const saved = localStorage.getItem('allBookings');
        if (saved) allBookings = JSON.parse(saved);
    }
    return allBookings;
}

function renderCalendar() {
    const calendarGrid = document.getElementById('calendarGrid');
    const currentMonthEl = document.getElementById('currentMonth');
    if (!calendarGrid) return;

    const year = currentDate.getFullYear();
    const month = currentDate.getMonth();
    const firstDay = new Date(year, month, 1);
    const lastDay = new Date(year, month + 1, 0);
    const startDayOfWeek = firstDay.getDay();

    const monthNames = ['Janeiro', 'Fevereiro', 'Marco', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
    currentMonthEl.textContent = `${monthNames[month]} ${year}`;

    calendarGrid.innerHTML = '';

    const weekdays = ['D', 'S', 'T', 'Q', 'Q', 'S', 'S'];
    weekdays.forEach(day => {
        const header = document.createElement('div');
        header.className = 'calendar-weekday';
        header.textContent = day;
        calendarGrid.appendChild(header);
    });

    for (let i = 0; i < startDayOfWeek; i++) {
        const emptyDay = document.createElement('div');
        emptyDay.className = 'calendar-day empty';
        calendarGrid.appendChild(emptyDay);
    }

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const nomesDias = ['Domingo','Segunda','Terça','Quarta','Quinta','Sexta','Sábado'];

    for (let day = 1; day <= lastDay.getDate(); day++) {
        const date = new Date(year, month, day);
        const isToday = date.toDateString() === today.toDateString();
        const isPast = date < today;
        const isAvailable = isDateAvailable(date) && !isPast;

        const dayEl = document.createElement('div');
        dayEl.className = 'calendar-day';
        if (isToday) dayEl.classList.add('today');
        if (isAvailable) dayEl.classList.add('available');
        if (!isAvailable) dayEl.classList.add('unavailable');
        dayEl.textContent = day;

        if (isAvailable) {
            dayEl.style.cursor = 'pointer';
            dayEl.addEventListener('click', () => selectDate(date));
        } else {
            dayEl.style.cursor = 'not-allowed';
            const dow = date.getDay();
            if (dow === 0) {
                dayEl.title = 'Domingo - Fechado';
            } else if (!HORARIO_FUNCIONAMENTO[dow]) {
                dayEl.title = nomesDias[dow] + ' - Fechado';
            } else if (isDateBlocked(date)) {
                const mesStr = formatDateStr(date).substring(0, 7);
                if (blockedDatesCache.includes(mesStr)) {
                    dayEl.title = 'Barbearia fechada neste mês';
                } else {
                    dayEl.title = 'Barbearia fechada';
                }
            } else if (isPast) {
                dayEl.title = 'Data ja passou';
            }
        }
        calendarGrid.appendChild(dayEl);
    }
}

function setupServiceChangeListener() {
    const serviceSelect = document.getElementById('bookingService');
    if (serviceSelect) {
        serviceSelect.addEventListener('change', async () => {
            if (selectedDate) {
                await loadAllBookings();
                const times = getAvailableTimes(selectedDate, allBookings);
                const timeSlotsContainer = document.getElementById('timeSlots');

                if (timeSlotsContainer) {
                    if (times.length === 0) {
                        timeSlotsContainer.innerHTML = '<div style="padding: 10px; text-align: center; color: var(--silver-soft);">Nenhum horario disponivel para este servico</div>';
                    } else {
                        timeSlotsContainer.innerHTML = times.map(t => `<button class="time-slot" data-time="${t}">${t}</button>`).join('');
                        document.querySelectorAll('.time-slot').forEach(btn => {
                            btn.addEventListener('click', (e) => {
                                e.stopPropagation();
                                selectTime(btn.dataset.time);
                            });
                        });
                    }
                }

                const confirmBtn = document.getElementById('confirmBookingBtn');
                if (confirmBtn) confirmBtn.disabled = true;
                selectedTime = null;
            }
        });
    }
}

async function selectDate(date) {
    console.log('Data selecionada:', formatDateDisplay(date));
    selectedDate = date;
    selectedTime = null;

    await loadAllBookings();

    const times = getAvailableTimes(date, allBookings);
    const timeSlotsContainer = document.getElementById('timeSlots');

    if (timeSlotsContainer) {
        if (times.length === 0) {
            timeSlotsContainer.innerHTML = '<div style="padding: 10px; text-align: center; color: var(--silver-soft);">Nenhum horario disponivel nesta data</div>';
        } else {
            timeSlotsContainer.innerHTML = times.map(t => `<button class="time-slot" data-time="${t}">${t}</button>`).join('');

            document.querySelectorAll('.time-slot').forEach(btn => {
                btn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    selectTime(btn.dataset.time);
                });
            });
        }
    }

    const confirmBtn = document.getElementById('confirmBookingBtn');
    if (confirmBtn) confirmBtn.disabled = true;

    document.querySelectorAll('.calendar-day').forEach(el => el.classList.remove('selected'));
    const dayElements = document.querySelectorAll('.calendar-day:not(.empty)');
    for (let el of dayElements) {
        if (parseInt(el.textContent) === date.getDate()) {
            el.classList.add('selected');
            break;
        }
    }
}

function selectTime(time) {
    console.log('Horario selecionado:', time);
    selectedTime = time;

    document.querySelectorAll('.time-slot').forEach(el => el.classList.remove('selected'));
    const slots = document.querySelectorAll('.time-slot');
    for (let btn of slots) {
        if (btn.dataset.time === time) {
            btn.classList.add('selected');
            break;
        }
    }

    const confirmBtn = document.getElementById('confirmBookingBtn');
    if (confirmBtn) {
        confirmBtn.disabled = false;
    }
}

async function confirmBooking() {
    console.log('Botao Confirmar clicado');

    const userJson = localStorage.getItem('currentUser');
    if (!userJson) {
        alert('Faca login para agendar');
        document.getElementById('bookingModal').style.display = 'none';
        document.getElementById('authModal').style.display = 'block';
        return;
    }

    const currentUser = JSON.parse(userJson);

    if (!selectedDate) {
        alert('Selecione uma data primeiro');
        return;
    }

    if (!selectedTime) {
        alert('Selecione um horario');
        return;
    }

    const serviceSelect = document.getElementById('bookingService');
    const service = serviceSelect ? serviceSelect.value : 'Cabelo';

    await loadAllBookings();
    const availableTimes = getAvailableTimes(selectedDate, allBookings);

    if (!availableTimes.includes(selectedTime)) {
        alert('Este horario nao esta mais disponivel. Por favor, selecione outro.');
        await selectDate(selectedDate);
        return;
    }

    const bookingData = {
        userId: currentUser.phone,
        userName: currentUser.name,
        service: service,
        date: formatDateStr(selectedDate),
        time: selectedTime
    };

    try {
        const response = await fetch('/api/booking', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(bookingData)
        });

        const data = await response.json();

        if (response.ok) {
            alert(`Reserva confirmada! ${service} para ${formatDateDisplay(selectedDate)} as ${selectedTime}`);

            selectedDate = null;
            selectedTime = null;
            document.getElementById('bookingModal').style.display = 'none';
            await renderCalendar();

            const timeSlotsContainer = document.getElementById('timeSlots');
            if (timeSlotsContainer) {
                timeSlotsContainer.innerHTML = '<div style="text-align:center; padding:10px;">Selecione uma data</div>';
            }

            const confirmBtn = document.getElementById('confirmBookingBtn');
            if (confirmBtn) confirmBtn.disabled = true;
        } else {
            alert('Erro: ' + (data.error || 'Falha ao fazer reserva'));
        }
    } catch (error) {
        console.error('Erro:', error);
        alert('Erro de conexao. Tente novamente.');
    }
}

async function showMyBookings() {
    const userJson = localStorage.getItem('currentUser');
    if (!userJson) {
        alert('Faça login para ver sua agenda');
        document.getElementById('authModal').style.display = 'block';
        return;
    }

    const currentUser = JSON.parse(userJson);
    await loadAllBookings();

    const hoje = new Date();
    const hojeStr = formatDateStr(hoje);

    const myBookings = allBookings.filter(b => {
        if (b.userId !== currentUser.phone) return false;
        return b.date >= hojeStr;
    });

    myBookings.sort((a, b) => {
        if (a.date !== b.date) return a.date.localeCompare(b.date);
        return a.time.localeCompare(b.time);
    });

    const container = document.getElementById('agendaList');
    if (!container) {
        console.error('Elemento agendaList nao encontrado!');
        if (myBookings.length === 0) {
            alert('Voce nao tem agendamentos futuros');
        } else {
            let message = 'MINHA AGENDA\n\n';
            myBookings.forEach((booking, index) => {
                const partes = booking.date.split('-');
                const dataFormatada = `${partes[2]}/${partes[1]}/${partes[0]}`;
                message += `${index + 1}. ${dataFormatada} as ${booking.time}\n`;
                message += `   Servico: ${booking.service}\n\n`;
            });
            message += 'Para cancelar, entre em contato com a barbearia.';
            alert(message);
        }
        return;
    }

    if (myBookings.length === 0) {
        container.innerHTML = `
            <div class="agenda-empty">
                <i class="fas fa-calendar-times"></i>
                <p>Você ainda não tem agendamentos</p>
                <small>Clique em "Reservas" para agendar um horário</small>
            </div>
        `;
    } else {
        container.innerHTML = myBookings.map(booking => {
            const partes = booking.date.split('-');
            const dataFormatada = `${partes[2]}/${partes[1]}/${partes[0]}`;
            return `
                <div class="agenda-item">
                    <div class="agenda-date">
                        <i class="fas fa-calendar-day"></i> ${dataFormatada}
                    </div>
                    <div class="agenda-time">
                        <i class="fas fa-clock"></i> ${booking.time}
                    </div>
                    <div class="agenda-service">
                        <i class="fas fa-cut"></i> Serviço: ${booking.service}
                    </div>
                </div>
            `;
        }).join('');

        container.innerHTML += `
            <div class="agenda-cancel">
                <i class="fas fa-phone-alt"></i> Para cancelar, entre em contato com a barbearia
            </div>
        `;
    }

    const agendaModal = document.getElementById('agendaModal');
    if (agendaModal) {
        agendaModal.style.display = 'flex';
    } else {
        console.error('Modal agendaModal nao encontrado!');
    }
}

// Recarrega bloqueios ao voltar o mês
async function prevMonth() {
    currentDate.setMonth(currentDate.getMonth() - 1);
    selectedDate = null;
    selectedTime = null;
    await loadBlockedDates();
    renderCalendar();

    const timeSlotsContainer = document.getElementById('timeSlots');
    if (timeSlotsContainer) {
        timeSlotsContainer.innerHTML = '<div style="text-align:center; padding:10px;">Selecione uma data</div>';
    }

    const confirmBtn = document.getElementById('confirmBookingBtn');
    if (confirmBtn) confirmBtn.disabled = true;
}

// Recarrega bloqueios ao avançar o mês
async function nextMonth() {
    currentDate.setMonth(currentDate.getMonth() + 1);
    selectedDate = null;
    selectedTime = null;
    await loadBlockedDates();
    renderCalendar();

    const timeSlotsContainer = document.getElementById('timeSlots');
    if (timeSlotsContainer) {
        timeSlotsContainer.innerHTML = '<div style="text-align:center; padding:10px;">Selecione uma data</div>';
    }

    const confirmBtn = document.getElementById('confirmBookingBtn');
    if (confirmBtn) confirmBtn.disabled = true;
}

async function initCalendar() {
    console.log('Inicializando calendario...');
    currentDate = new Date();
    selectedDate = null;
    selectedTime = null;

    await loadHorariosFuncionamento();
    await loadAlmocoConfig();
    await loadServices();
    await loadBlockedDates();
    await loadAllBookings();

    renderCalendar();
    setupServiceChangeListener();

    const prevBtn = document.getElementById('prevMonth');
    const nextBtn = document.getElementById('nextMonth');
    const myBookingsBtn = document.getElementById('myBookingsBtn');
    const confirmBtn = document.getElementById('confirmBookingBtn');

    if (prevBtn) {
        const newPrevBtn = prevBtn.cloneNode(true);
        prevBtn.parentNode.replaceChild(newPrevBtn, prevBtn);
        newPrevBtn.onclick = prevMonth;
    }

    if (nextBtn) {
        const newNextBtn = nextBtn.cloneNode(true);
        nextBtn.parentNode.replaceChild(newNextBtn, nextBtn);
        newNextBtn.onclick = nextMonth;
    }

    if (myBookingsBtn) {
        const newMyBookingsBtn = myBookingsBtn.cloneNode(true);
        myBookingsBtn.parentNode.replaceChild(newMyBookingsBtn, myBookingsBtn);
        newMyBookingsBtn.onclick = showMyBookings;
    }

    if (confirmBtn) {
        const newConfirmBtn = confirmBtn.cloneNode(true);
        confirmBtn.parentNode.replaceChild(newConfirmBtn, confirmBtn);
        newConfirmBtn.onclick = confirmBooking;
        newConfirmBtn.disabled = true;
    }

    console.log('🕐 Horários de funcionamento:', HORARIO_FUNCIONAMENTO);
    console.log('🍽️ Horário de almoço:', almocoConfig);
    console.log('🚫 Datas bloqueadas:', blockedDatesCache);
    console.log('✅ Calendario inicializado com servicos:', servicosCache.map(s => s.name).join(', '));
}

window.initCalendar = initCalendar;
window.confirmBooking = confirmBooking;
window.showMyBookings = showMyBookings;
window.renderCalendar = renderCalendar;

console.log('Calendar.js carregado - Busca horários e serviços do MongoDB automaticamente');