// Account access and device QR code.
(function () {
  var form = document.getElementById('authForm');
  var tabs = document.querySelector('.auth-tabs');
  var nameField = document.getElementById('nameField');
  var nameInput = document.getElementById('authName');
  var password = document.getElementById('authPassword');
  var deviceField = document.getElementById('deviceField');
  var deviceInput = document.getElementById('deviceId');
  var pairingCodeInput = document.getElementById('pairingCode');
  var title = document.getElementById('authTitle');
  var subtitle = document.getElementById('authSubtitle');
  var submit = document.getElementById('authSubmit');
  var logout = document.getElementById('authLogout');
  var message = document.getElementById('authMessage');
  var cameraBox = document.getElementById('cameraBox');
  var cameraStatus = document.getElementById('cameraStatus');
  var video = document.getElementById('qrVideo');
  var stream = null;
  var scanFrame = 0;
  var mode = 'login';

  function showMessage(text, isError) {
    message.textContent = text;
    message.classList.toggle('error', Boolean(isError));
  }

  function normalizeDeviceUid(value) {
    if (typeof value !== 'string') return null;
    var uid = value.replace(/[:-]/g, '').trim();
    return /^(?:[0-9a-f]{8}|[0-9a-f]{14}|[0-9a-f]{20})$/i.test(uid)
      ? uid.toUpperCase()
      : null;
  }

  function getDeviceUid(value) {
    var directUid = normalizeDeviceUid(value);
    if (directUid) return directUid;

    try {
      var url = new URL(value, window.location.origin);
      if (url.origin !== window.location.origin) return null;
      return normalizeDeviceUid(url.searchParams.get('device_uid') || url.searchParams.get('device'));
    } catch {
      return null;
    }
  }

  function stopCamera() {
    if (scanFrame) cancelAnimationFrame(scanFrame);
    scanFrame = 0;
    if (stream) {
      stream.getTracks().forEach(function (track) {
        track.stop();
      });
      stream = null;
    }
    video.srcObject = null;
    cameraBox.hidden = true;
  }

  function setMode(next) {
    mode = next;
    var registering = mode === 'register';
    nameField.hidden = !registering;
    nameInput.required = registering;
    password.autocomplete = registering ? 'new-password' : 'current-password';
    deviceField.hidden = !registering;
    deviceInput.required = registering;
    pairingCodeInput.required = registering;
    title.textContent = registering ? 'Crie sua conta' : 'Boas-vindas de volta';
    subtitle.textContent = registering
      ? 'Preencha seus dados e conecte seu dispositivo.'
      : 'Entre para continuar acompanhando sua jornada.';
    submit.textContent = registering ? 'Criar conta' : 'Entrar';
    document.getElementById('loginTab').setAttribute('aria-selected', String(!registering));
    document.getElementById('registerTab').setAttribute('aria-selected', String(registering));
    showMessage('', false);
    stopCamera();
  }

  function showSignedIn(user) {
    form.hidden = true;
    tabs.hidden = true;
    logout.hidden = false;
    title.textContent = 'Olá, ' + user.name;
    subtitle.textContent = user.deviceId
      ? 'Dispositivo conectado: ' + user.deviceId
      : 'Sua conta Flora Scan está conectada.';
    showMessage('Login realizado com sucesso.', false);
  }

  setMode('login');

  var linkedUid = getDeviceUid(
    new URLSearchParams(window.location.search).get('device_uid') ||
    new URLSearchParams(window.location.search).get('device') ||
    ''
  );
  if (linkedUid) {
    deviceInput.value = linkedUid;
    setMode('register');
    showMessage('Etiqueta NFC identificada. Confira o UID para criar sua conta.', false);
  }

  document.querySelectorAll('.auth-tab').forEach(function (tab) {
    tab.addEventListener('click', function () {
      setMode(tab.dataset.mode);
    });
  });

  form.addEventListener('submit', async function (event) {
    event.preventDefault();
    if (!form.reportValidity()) return;

    submit.disabled = true;
    showMessage(mode === 'register' ? 'Criando sua conta…' : 'Verificando seus dados…', false);

    var payload = {
      email: document.getElementById('authEmail').value.trim(),
      password: password.value
    };

    if (mode === 'register') {
      payload.name = nameInput.value.trim();
      payload.deviceId = deviceInput.value.trim();
      payload.pairingCode = pairingCodeInput.value.trim();
    }

    try {
      var response = await fetch('/api/auth/' + mode, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(payload)
      });
      var result = await response.json();

      if (!response.ok) {
        throw new Error(result.error || 'Não foi possível concluir o acesso.');
      }

      showSignedIn(result.user);
    } catch (error) {
      showMessage(
        error instanceof TypeError
          ? 'Não foi possível conectar ao servidor. Inicie o Flora Scan com npm start.'
          : error.message,
        true
      );
    } finally {
      submit.disabled = false;
    }
  });

  logout.addEventListener('click', async function () {
    logout.disabled = true;
    try {
      var response = await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'same-origin'
      });
      if (!response.ok) throw new Error('Não foi possível encerrar a sessão.');
      form.reset();
      form.hidden = false;
      tabs.hidden = false;
      logout.hidden = true;
      setMode('login');
    } catch (error) {
      showMessage(error.message, true);
    } finally {
      logout.disabled = false;
    }
  });

  function showCameraError(text) {
    cameraStatus.textContent = text;
    cameraStatus.classList.add('error');
  }

  function scanWithDetector(detector) {
    if (!stream || cameraBox.hidden) return;
    detector.detect(video).then(function (codes) {
      if (!stream) return;
      if (codes.length) {
        var uid = getDeviceUid(codes[0].rawValue);
        if (!uid) {
          showCameraError('O QR Code não contém um UID NFC válido.');
          scanFrame = requestAnimationFrame(function () {
            scanWithDetector(detector);
          });
          return;
        }
        deviceInput.value = uid;
        cameraStatus.textContent = 'UID NFC lido. Confira e continue.';
        cameraStatus.classList.remove('error');
        stopCamera();
        return;
      }
      scanFrame = requestAnimationFrame(function () {
        scanWithDetector(detector);
      });
    }).catch(function () {
      showCameraError('Não foi possível ler este QR Code. Digite o ID manualmente.');
      stopCamera();
    });
  }

  document.getElementById('scanQr').addEventListener('click', function () {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      cameraBox.hidden = false;
      showCameraError('A leitura pela câmera não está disponível neste navegador. Digite o ID manualmente.');
      return;
    }
    if (!('BarcodeDetector' in window)) {
      cameraBox.hidden = false;
      showCameraError('Este navegador não oferece leitura de QR Code pela câmera. Digite o ID manualmente.');
      return;
    }

    var detector;
    try {
      detector = new BarcodeDetector({ formats: ['qr_code'] });
    } catch {
      cameraBox.hidden = false;
      showCameraError('Não foi possível iniciar a leitura de QR Code neste navegador.');
      return;
    }

    cameraBox.hidden = false;
    cameraStatus.textContent = 'Solicitando acesso à câmera…';
    cameraStatus.classList.remove('error');
    navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' } },
      audio: false
    }).then(function (cameraStream) {
      if (cameraBox.hidden) {
        cameraStream.getTracks().forEach(function (track) {
          track.stop();
        });
        return;
      }
      stream = cameraStream;
      video.srcObject = stream;
      return video.play().then(function () {
        cameraStatus.textContent = 'Aponte a câmera para o QR Code do dispositivo.';
        scanWithDetector(detector);
      });
    }).catch(function () {
      if (stream) {
        stream.getTracks().forEach(function (track) {
          track.stop();
        });
        stream = null;
      }
      video.srcObject = null;
      showCameraError('A câmera não pôde ser acessada. Verifique a permissão ou digite o ID manualmente.');
    });
  });

  document.getElementById('closeCamera').addEventListener('click', stopCamera);
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) stopCamera();
  });

  fetch('/api/auth/me', { credentials: 'same-origin' })
    .then(function (response) {
      if (!response.ok) throw new Error('Não foi possível verificar a sessão.');
      return response.json();
    })
    .then(function (result) {
      if (result.user) showSignedIn(result.user);
    })
    .catch(function () {
      showMessage('Servidor indisponível. Inicie o Flora Scan com npm start para criar sua conta ou entrar.', true);
    });
})();
