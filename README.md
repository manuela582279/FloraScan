# Flora Scan Early

Aplicação de acompanhamento do Flora Scan com cadastro/login, vínculo de etiqueta RFID/NFC pelo UID e recebimento de eventos MQTT do ESP32 através de webhooks HTTP.

## Requisitos e execução local

- Node.js 20 ou superior.
- Dependências instaladas com `npm install`.

Na pasta do projeto, execute:

```sh
npm start
```

Abra <http://127.0.0.1:4173>. A página precisa ser servida pelo Node.js para que cadastro, login, sessões e a API de leituras funcionem; abrir `index.html` diretamente não inicia a API.

O banco SQLite é criado automaticamente em `data/florascan.sqlite`. Para usar outra porta ou arquivo:

```sh
PORT=8080 FLORASCAN_DB_PATH=/caminho/seguro/florascan.sqlite npm start
```

### Webhook no ambiente local

Defina um segredo aleatório de pelo menos 32 bytes antes de iniciar o servidor:

```sh
FLORASCAN_WEBHOOK_SECRET='segredo-do-webhook-com-32-bytes-ou-mais' \
FLORASCAN_PAIRING_ADMIN_SECRET='segredo-de-provisionamento-com-32-bytes-ou-mais' \
npm start
```

O segredo do webhook é aceito no cabeçalho `Authorization` como valor puro ou `Bearer <segredo>`. O segredo de provisionamento é aceito somente como `Bearer <segredo>`. Nunca inclua nenhum deles no código do navegador ou no firmware. Para testar os webhooks locais, o EMQX precisa conseguir acessar o servidor; `127.0.0.1` só é acessível na própria máquina, então use um endereço HTTPS acessível na rede ou um túnel de desenvolvimento protegido.

## Integração MQTT / EMQX

O fluxo configurado é **ESP32 → EMQX → webhook HTTPS → banco de dados → painel**. A página consulta a leitura mais recente a cada dois segundos e apresenta o resultado, os valores LDR, o modo, o horário UTC e se a leitura é simulada ou real.

Use os parâmetros definidos na especificação do dispositivo:

- Broker: `t1660ebb.ala.us-east-1.emqxsl.com`, porta TLS `8883`, QoS `1`.
- Tópico: `florascan/leituras`.
- Regra SQL do EMQX: `SELECT payload FROM "florascan/leituras"`.
- Ação webhook: `POST https://<seu-host>/api/florascan/leituras`, com `Content-Type: application/json` e `Authorization: Bearer <FLORASCAN_WEBHOOK_SECRET>`.
- Tópico NFC/RFID: `florascan/rfid`; regra SQL: `SELECT payload FROM "florascan/rfid"`.
- Ação webhook NFC: `POST https://<seu-host>/api/florascan/rfid`, com os mesmos cabeçalhos de autenticação.

O firmware deve publicar o UID da etiqueta lido pelo RC522, em hexadecimal sem separadores e com 4, 7 ou 10 bytes (8, 14 ou 20 dígitos):

```json
{
  "tipo": "rfid",
  "uid": "04A1B2C3D4E5F6"
}
```

O webhook cria uma etiqueta NFC não vinculada ou atualiza seu último reconhecimento. A etiqueta NTAG213 pode ser gravada com uma URL única que contenha o mesmo UID:

```text
https://flora-scan-seven.vercel.app/?device_uid=04A1B2C3D4E5F6#acesso
```

O usuário pode criar a conta e entrar sem um dispositivo. Depois do login, a área da conta permite ler o QR Code ou digitar o UID e informar o código de pareamento para vincular o dispositivo. O QR Code pode conter o UID diretamente ou a URL NFC acima. O vínculo só é aceito se o UID já tiver sido observado pelo webhook RFID, ainda não estiver vinculado e o código estiver válido. O código de pareamento continua sendo entregue separadamente e não deve ser gravado no QR Code.

### Provisionamento do código de pareamento

1. Configure `FLORASCAN_PAIRING_ADMIN_SECRET` no backend (Vercel e/ou servidor local).
2. Depois que o webhook RFID tiver registrado a etiqueta, uma pessoa autorizada emite o código uma única vez:

```sh
curl --fail-with-body -X POST 'https://flora-scan-seven.vercel.app/api/florascan/pairing-code' \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $FLORASCAN_PAIRING_ADMIN_SECRET" \
  --data '{"uid":"04A1B2C3D4E5F6"}'
```

3. Entregue `pairing_code` ao proprietário em um canal separado da etiqueta/URL. O código aleatório tem 128 bits, vale por 24 horas, só pode ser usado uma vez e é invalidado por uma nova emissão.

A API persiste somente o hash SHA-256 do código e o horário de expiração. Não grave o código na etiqueta NFC, não o inclua na URL nem o envie no tópico público MQTT. O código deve ser mostrado e armazenado com o cuidado de uma credencial enquanto não for usado.

Inclua o UID em cada mensagem do tópico `florascan/leituras` para relacionar a leitura ao dispositivo:

```json
{
  "evento_id": "evento-unico-do-dispositivo",
  "ldr": 512,
  "referencia_ldr": 480,
  "modo": "aleatorio",
  "resultado": "Atencao",
  "simulado": false,
  "device_uid": "04A1B2C3D4E5F6"
}
```

`modo` aceita `aleatorio` ou `ok_fixo`; `resultado` aceita `OK`, `Atencao` ou `Critico`. `evento_id` é obrigatório e único: eventos repetidos recebem uma resposta de sucesso sem criar uma segunda leitura. `device_uid` é opcional para compatibilidade com firmware anterior, mas precisa corresponder a uma etiqueta reconhecida quando enviado. A hora de recebimento é gerada pelo servidor em UTC.

Rotas:

- `POST /api/florascan/leituras`: recebe eventos autenticados do EMQX.
- `GET /api/florascan/leituras`: retorna a leitura mais recente para o painel.
- `POST /api/florascan/rfid`: recebe e registra UIDs autenticados do tópico RFID.
- `POST /api/florascan/pairing-code`: emite um código de uso único, autenticado por `FLORASCAN_PAIRING_ADMIN_SECRET`.
- `POST /api/auth/register` e `POST /api/auth/login`: cadastro e autenticação sem exigir dispositivo.
- `POST /api/auth/device`: vincula um dispositivo à conta autenticada usando UID e código de pareamento.
- `GET /api/auth/me` e `POST /api/auth/logout`: consulta e encerramento da sessão.

O guia consolidado descreve o evento RFID com `url` genérica, que não identifica a etiqueta. O firmware precisa ser atualizado para publicar `uid` e incluir `device_uid` nos eventos de leitura antes que o pareamento e a associação de leituras funcionem. O firmware PlatformIO citado no guia (`nerdwork/FloraScan`) não está incluído neste workspace; por isso, este repositório documenta o novo contrato e implementa os endpoints, mas não altera nem valida o código do ESP32.

## Deploy na Vercel

A versão serverless usa PostgreSQL e requer:

- `DATABASE_URL` (ou `POSTGRES_URL`): string de conexão PostgreSQL.
- `FLORASCAN_WEBHOOK_SECRET`: segredo aleatório com pelo menos 32 bytes, configurado também no cabeçalho da ação webhook do EMQX.
- `FLORASCAN_PAIRING_ADMIN_SECRET`: segredo administrativo aleatório com pelo menos 32 bytes, usado somente por operadores autorizados para emitir códigos de pareamento.

Configure essas variáveis no projeto Vercel e faça o deploy. As funções em `api/florascan/leituras.js`, `api/florascan/rfid.js` e `api/auth/` criam suas tabelas e índices necessários automaticamente. Aponte as duas ações EMQX para o endereço HTTPS público do deployment. O deploy usa PostgreSQL para contas, sessões, etiquetas NFC e leituras; o servidor local continua usando SQLite. Para testes locais, configure o webhook EMQX para um endereço do servidor local acessível ao broker. Não misture o webhook de produção com o cadastro local: os bancos PostgreSQL e SQLite não compartilham os UIDs registrados.

O UID RFID é identificador, não segredo criptográfico: etiquetas podem ser copiadas ou simuladas. O código aleatório de uso único comprova acesso ao canal separado de provisionamento; não transforma o UID em credencial criptográfica nem impede clonagem de uma tag depois do pareamento.

## Dados e autenticação local

- `users`: nome, e-mail único e hash/salt da senha.
- `devices`: vínculo exclusivo entre um ID de dispositivo e uma conta.
- `nfc_tags`: UID observado pelo RC522, data do último reconhecimento e conta vinculada (ou `NULL` enquanto não reivindicado).
- `pairing_code_hash` / `pairing_expires_at`: hash e prazo do código de provisionamento pendente; ambos são limpos quando o cadastro vincula a etiqueta.
- `sessions`: sessões com token aleatório guardado somente como hash e validade de sete dias.
- `florascan_readings`: eventos MQTT com `evento_id` único, valores do sensor, classificação, modo, flag de simulação e horário UTC.
- Senhas são derivadas com `scrypt`; o navegador recebe apenas um cookie `HttpOnly`, `SameSite=Lax`.

O vínculo do dispositivo associa o UID previamente reconhecido à conta autenticada e impede que uma etiqueta já vinculada seja reivindicada novamente. Cada conta pode vincular um dispositivo. O backend local mantém o vínculo em `nfc_tags` e `devices`; no PostgreSQL, as funções serverless usam as tabelas `users`, `devices`, `sessions`, `florascan_nfc_tags` e `florascan_readings`. Em produção, use HTTPS, defina `NODE_ENV=production` para habilitar o atributo `Secure` do cookie local e adicione um código de pareamento secreto se for necessário comprovar a posse com segurança.

## Testes

```sh
npm test
```
