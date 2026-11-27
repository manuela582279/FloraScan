# Flora Scan Early

## Requisitos

- Node.js 20 ou superior.
- Dependências instaladas com `npm install`.

## Executar

Na pasta do projeto:

```sh
npm start
```

Abra <http://127.0.0.1:4173>. A página precisa ser servida pelo Node.js para que cadastro, login e sessões funcionem; abrir `index.html` diretamente não inicia a API.

O banco SQLite é criado automaticamente em `data/florascan.sqlite`. Para usar outro endereço ou arquivo:

```sh
PORT=8080 FLORASCAN_DB_PATH=/caminho/seguro/florascan.sqlite npm start
```

## Dados e autenticação

- `users`: nome, e-mail único e hash/salt da senha.
- `devices`: vínculo exclusivo entre um ID de dispositivo e uma conta.
- `sessions`: sessões com token aleatório guardado somente como hash e validade de sete dias.
- Senhas são derivadas com `scrypt`; o navegador recebe apenas um cookie `HttpOnly`, `SameSite=Lax`.

O protótipo associa o ID informado à conta, mas não consulta um inventário de aparelhos nem comprova a posse física do dispositivo. Para produção, cadastre os aparelhos previamente e valide um código de pareamento no QR Code. Em produção, use HTTPS e defina `NODE_ENV=production` para habilitar o atributo `Secure` do cookie.

## Testes

```sh
npm test
```
