'use strict';
/**
 * Fecho do caixa num navegador real (regras do dono, 20/11/2026): com contas por pagar o ecrã mostra-as e não deixa
 * fechar; com a contagem errada pede a justificação e só fecha com ela.
 */
const { test, expect } = require('@playwright/test');

test('fecho do caixa: contas por pagar bloqueiam; diferença exige justificação', async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 860 });
  const erros = [];
  page.on('pageerror', e => erros.push(e.message));
  page.on('console', m => { if (m.type() === 'error' && !/favicon|Failed to load resource/i.test(m.text())) erros.push(m.text()); });
  page.on('response', r => { if (r.url().startsWith('http://127.0.0.1') && r.status() >= 500) erros.push(`HTTP ${r.status()}: ${r.url()}`); });
  await page.goto('/');
  await page.fill('#login-email', 'dono@e2e.ao');
  await page.fill('#login-senha', '246810');
  await page.click('#btn-entrar');
  await expect(page.locator('#app')).toBeVisible();

  // caixa aberto e uma conta de balcão fechada por receber
  const pedidoId = await page.evaluate(async () => {
    const h = { Authorization: `Bearer ${NUK.token}`, 'Content-Type': 'application/json' };
    const e = await (await fetch('/api/caixa', { headers: h })).json();
    if (!e.aberta) await fetch('/api/caixa/abrir', { method: 'POST', headers: h, body: JSON.stringify({ fundo_inicial: 0 }) });
    const prods = await (await fetch('/api/produtos?limit=50', { headers: h })).json();
    const prod = (prods.data || prods).find(p => Number(p.preco) > 0);
    const p = await (await fetch('/api/pedidos', { method: 'POST', headers: h, body: JSON.stringify({ origem: 'BALCAO', itens: [{ produto_id: prod.id, quantidade: 1 }] }) })).json();
    await fetch(`/api/pedidos/${p.id}/status`, { method: 'PATCH', headers: h, body: JSON.stringify({ status: 'FECHADO' }) });
    return p.id;
  });

  await page.evaluate(() => carregarModulo('caixa'));
  await expect(page.locator('#topbar-titulo')).toHaveText(/Caixa/);
  await page.click('button:has-text("Fechar caixa")');
  await expect(page.getByText('Não pode fechar o caixa:')).toBeVisible();
  await expect(page.locator('#modal-box button:has-text("Fechar caixa")')).toHaveCount(0);
  await page.screenshot({ path: process.env.E2E_CAPTURAS ? `${process.env.E2E_CAPTURAS}/fecho-1-contas.png` : undefined });
  // a chefia regista a conta deste teste como não paga (cliente saiu sem pagar), com motivo
  const n = await page.evaluate(() => window._pendenciasFecho.contas.length);
  const idx = await page.evaluate(id => window._pendenciasFecho.contas.findIndex(c => c.id === id), pedidoId);
  await page.locator('#modal-box button:has-text("Saiu sem pagar")').nth(idx).click();
  await expect(page.locator('#modal-box')).toContainText('Cliente saiu sem pagar');
  await page.click('#modal-box button:has-text("Sim, confirmar")');
  await expect(page.locator('.toast', { hasText: 'Escreva o motivo' })).toBeVisible();
  await page.fill('#perda-motivo', 'Cliente do balcão saiu sem pagar');
  if (process.env.E2E_CAPTURAS) await page.screenshot({ path: `${process.env.E2E_CAPTURAS}/fecho-1b-nao-paga.png` });
  await page.click('#modal-box button:has-text("Sim, confirmar")');
  await expect(page.locator('.toast', { hasText: 'registada como não paga' })).toBeVisible();
  expect(await page.evaluate(async () => (await (await fetch('/api/caixa', { headers: { Authorization: `Bearer ${NUK.token}` } })).json()).pendencias.n)).toBe(n - 1);
  await page.evaluate(() => carregarModulo('recebimentos'));
  await expect(page.locator('#topbar-titulo')).toHaveText(/Receber/);

  // recebe todas as contas em aberto (as deste teste e as que outros testes deixaram)
  await page.evaluate(async () => {
    const h = { Authorization: `Bearer ${NUK.token}`, 'Content-Type': 'application/json' };
    const e = await (await fetch('/api/caixa', { headers: h })).json();
    for (const c of e.pendencias.contas.filter(c => c.status !== 'FECHADO')) {
      await fetch(`/api/pedidos/${c.id}/status`, { method: 'PATCH', headers: h, body: JSON.stringify({ status: c.por_validar ? 'CANCELADO' : 'FECHADO' }) });
    }
    const f = (await (await fetch('/api/caixa', { headers: h })).json()).pendencias.contas.map(c => c.id);
    if (f.length) await fetch('/api/caixa/receber', { method: 'POST', headers: h, body: JSON.stringify({ pedido_ids: f, metodo: 'TPA' }) });
  });
  expect(pedidoId).toBeTruthy();

  await page.evaluate(() => carregarModulo('caixa'));
  await expect(page.locator('#topbar-titulo')).toHaveText(/Caixa/);
  await page.click('button:has-text("Fechar caixa")');
  const esperado = await page.evaluate(() => window._caixaEstado.resumo.dinheiro_esperado);
  await page.fill('#cx-contado', String(esperado + 100));
  await expect(page.locator('#cx-just')).toBeVisible();
  await expect(page.locator('#cx-dif')).toContainText('Sobram 100');
  await page.locator('#modal-box button:has-text("Fechar caixa")').first().click();
  await expect(page.getByText(/escreva a justificação/i).first()).toBeVisible();
  await page.fill('#cx-just', 'Troco dado a mais na mesa 4');
  await page.screenshot({ path: process.env.E2E_CAPTURAS ? `${process.env.E2E_CAPTURAS}/fecho-2-justificacao.png` : undefined });
  await page.locator('#modal-box button:has-text("Fechar caixa")').first().click();
  await expect(page.getByText(/Caixa fechado com diferença justificada/)).toBeVisible();
  await expect(page.getByText('Justificação: Troco dado a mais na mesa 4')).toBeVisible(); // no histórico
  await page.screenshot({ path: process.env.E2E_CAPTURAS ? `${process.env.E2E_CAPTURAS}/fecho-3-historico.png` : undefined });

  // volta a abrir para os testes seguintes encontrarem o caixa como esperam
  await page.evaluate(async () => {
    await fetch('/api/caixa/abrir', { method: 'POST', headers: { Authorization: `Bearer ${NUK.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ fundo_inicial: 0 }) });
  });
  expect(erros).toEqual([]);
});

test('conta de mesa ainda na cozinha: «Fechar e receber» em Receber mesas desbloqueia o fecho (sem ciclo)', async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 860 });
  const erros = [];
  page.on('pageerror', e => erros.push(e.message));
  page.on('console', m => { if (m.type() === 'error' && !/favicon|Failed to load resource/i.test(m.text())) erros.push(m.text()); });
  page.on('response', r => { if (r.url().startsWith('http://127.0.0.1') && r.status() >= 500) erros.push(`HTTP ${r.status()}: ${r.url()}`); });
  await page.goto('/');
  await page.fill('#login-email', 'dono@e2e.ao');
  await page.fill('#login-senha', '246810');
  await page.click('#btn-entrar');
  await expect(page.locator('#app')).toBeVisible();

  // caixa aberto, nenhuma outra conta pendente, e um pedido de mesa que fica «na cozinha»
  const mesa = await page.evaluate(async () => {
    const h = { Authorization: `Bearer ${NUK.token}`, 'Content-Type': 'application/json' };
    const e = await (await fetch('/api/caixa', { headers: h })).json();
    if (!e.aberta) await fetch('/api/caixa/abrir', { method: 'POST', headers: h, body: JSON.stringify({ fundo_inicial: 0 }) });
    const pend = (await (await fetch('/api/caixa', { headers: h })).json()).pendencias.contas;
    for (const c of pend.filter(c => c.status !== 'FECHADO')) await fetch(`/api/pedidos/${c.id}/status`, { method: 'PATCH', headers: h, body: JSON.stringify({ status: c.por_validar ? 'CANCELADO' : 'FECHADO' }) });
    const f = (await (await fetch('/api/caixa', { headers: h })).json()).pendencias.contas.map(c => c.id);
    if (f.length) await fetch('/api/caixa/receber', { method: 'POST', headers: h, body: JSON.stringify({ pedido_ids: f, metodo: 'TPA' }) });
    const mesas = await (await fetch('/api/mesas', { headers: h })).json();
    const m = (mesas.data || mesas).find(x => x.status === 'LIVRE');
    const prods = await (await fetch('/api/produtos?limit=50', { headers: h })).json();
    const prod = (prods.data || prods).find(p => Number(p.preco) > 0);
    await fetch('/api/pedidos', { method: 'POST', headers: h, body: JSON.stringify({ origem: 'MESA', mesa_id: m.id, itens: [{ produto_id: prod.id, quantidade: 1 }] }) });
    return m.numero;
  });

  // o fecho mostra a conta com «Fechar conta» e o atalho para Receber mesas, que agora a mostra
  await page.evaluate(() => carregarModulo('caixa'));
  await page.click('button:has-text("Fechar caixa")');
  await expect(page.locator('#modal-box')).toContainText(`Mesa ${mesa}`);
  await expect(page.locator('#modal-box button:has-text("Fechar conta")')).toBeVisible();
  await page.click('#modal-box button:has-text("Ir para Receber mesas")');
  await expect(page.locator('#topbar-titulo')).toHaveText(/Receber/);
  await expect(page.getByText('AINDA POR FECHAR')).toBeVisible();
  if (process.env.E2E_CAPTURAS) await page.screenshot({ path: `${process.env.E2E_CAPTURAS}/fecho-4-por-fechar.png` });

  // «Fechar e receber» → abre o recebimento da mesa; recebe por TPA
  await page.click('button:has-text("Fechar e receber")');
  await expect(page.locator('#modal-box')).toContainText(`Receber · Mesa ${mesa}`);
  await page.selectOption('#rc-metodo', 'TPA');
  await page.click('#modal-box button:has-text("Confirmar recebimento")');
  await expect(page.getByText('Nada por receber.')).toBeVisible();

  // e o caixa já fecha
  await page.evaluate(() => carregarModulo('caixa'));
  await page.click('button:has-text("Fechar caixa")');
  await expect(page.locator('#cx-contado')).toBeVisible();
  expect(erros).toEqual([]);
});
