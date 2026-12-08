import express from 'express';

const app = express();
const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 3000);

app.get('/health', (_request, response) => {
  response.json({ status: 'ok' });
});

app.listen(port, host, (error) => {
  if (error) {
    console.error(error);
    process.exitCode = 1;
    return;
  }

  console.log(`BookBox API listening on http://${host}:${port}`);
});
