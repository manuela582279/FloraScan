// Polls the latest real ESP32 event and renders its sensor result.
(function () {
  var status = document.getElementById('readingConnection');
  var empty = document.getElementById('readingEmpty');
  var data = document.getElementById('readingData');
  var inFlight = false;
  var lastEventId = null;
  var timer = null;

  function setConnection(text, isError) {
    status.textContent = text;
    status.classList.toggle('error', Boolean(isError));
  }

  function displayReading(reading) {
    if (!reading) {
      data.hidden = true;
      empty.hidden = false;
      empty.textContent = 'Aguardando a primeira leitura enviada pelo Flora Scan.';
      return;
    }

    empty.hidden = true;
    data.hidden = false;
    document.getElementById('readingLdr').textContent = String(reading.ldr);
    document.getElementById('readingReference').textContent = String(reading.referencia_ldr);
    document.getElementById('readingMode').textContent = reading.modo === 'ok_fixo'
      ? 'OK fixo'
      : 'Aleatório';
    document.getElementById('readingDeviceUid').textContent = reading.device_uid || 'Não informado pelo firmware';

    var result = document.getElementById('readingResult');
    var resultLabels = {
      OK: 'OK',
      Atencao: 'Atenção',
      Critico: 'Crítico'
    };
    result.textContent = resultLabels[reading.resultado];
    result.className = 'reading-result reading-result-' + reading.resultado.toLowerCase();

    document.getElementById('readingSimulation').textContent = reading.simulado
      ? 'Simulação'
      : 'Leitura real';

    var receivedAt = new Date(reading.received_at);
    if (Number.isNaN(receivedAt.getTime())) {
      document.getElementById('readingReceived').textContent = 'Horário inválido';
    } else {
      document.getElementById('readingReceived').textContent =
        new Intl.DateTimeFormat('pt-BR', {
          dateStyle: 'short',
          timeStyle: 'medium',
          timeZone: 'UTC'
        }).format(receivedAt) + ' UTC';
    }
    if (reading.evento_id !== lastEventId) {
      lastEventId = reading.evento_id;
      document.getElementById('deviceReadingPanel').dataset.eventId = reading.evento_id;
    }
  }

  async function refreshReading() {
    if (inFlight || document.hidden) return;
    inFlight = true;

    try {
      var response = await fetch('/api/florascan/leituras', {
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        credentials: 'same-origin'
      });
      var result = await response.json();
      if (!response.ok) {
        throw new Error(result.error || 'Não foi possível consultar a leitura.');
      }

      displayReading(result.reading);
      setConnection('API disponível · consulta a cada 2 s', false);
    } catch (error) {
      setConnection('Sem conexão com a API de leituras', true);
      if (!lastEventId) {
        data.hidden = true;
        empty.hidden = false;
        empty.textContent = error instanceof TypeError
          ? 'Inicie o servidor local com npm start ou tente novamente em instantes.'
          : error.message;
      }
    } finally {
      inFlight = false;
    }
  }

  function startPolling() {
    if (timer) return;
    refreshReading();
    timer = setInterval(refreshReading, 2000);
  }

  function stopPolling() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      stopPolling();
    } else {
      startPolling();
    }
  });

  startPolling();
})();
