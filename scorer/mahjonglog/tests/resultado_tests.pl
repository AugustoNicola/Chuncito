% Tests de src/resultado.pl: el pipeline completo, de mano+situación a
% resultado final (yakus ordenados, han, fu, nivel y pago).

:- begin_tests(resultado).

sinFlags(situacion(este, sur, [], [], [])).

% ---- pagoTotal/2 ----

test(pago_total_ron) :- pagoTotal(pago(8000), 8000).
test(pago_total_tsumo_dealer) :- pagoTotal(pagoTsumoDealer(4000), 12000).
test(pago_total_tsumo_no_dealer) :- pagoTotal(pagoTsumo(2000, 4000), 8000).

% ---- yakusOrdenados/4: orden y dora ----

test(yakus_ordenados_respeta_el_orden_de_cliente) :-
    sinFlags(Situacion),
    once(yakusOrdenados([tanyao, pinfu, menzenTsumo],
        [pareja(m2,m2), escC(m3,m4,m5), escC(m3,m4,m5), escC(p3,p4,p5), escC(s3,s4,s5)],
        Situacion, Yakus)),
    Yakus == [yakuHan(menzenTsumo, 1), yakuHan(pinfu, 1), yakuHan(tanyao, 1)].

test(yakus_ordenados_agrega_dora_al_final) :-
    sinFlags(situacion(VR, VJ, _, _, F)),
    once(yakusOrdenados([tanyao],
        [pareja(m2,m2), triC(m5,m5,m5), escC(p3,p4,p5), escC(s3,s4,s5), escC(m6,m7,m8)],
        situacion(VR, VJ, [m5], [], F), Yakus)),
    % la pierna m5,m5,m5 coincide tres veces con la dora m5.
    Yakus == [yakuHan(tanyao, 1), yakuHan(dora, 3)].

test(yakus_ordenados_separa_dora_akadora_y_uradora) :-
    sinFlags(situacion(VR, VJ, _, _, F)),
    once(yakusOrdenados([tanyao],
        [pareja(m2,m2), triC(m5,m5R,m5), escC(p3,p4,p5), escC(s3,s4,s5), escC(m6,m7,m8)],
        situacion(VR, VJ, [m5], [m6], F), Yakus)),
    % dora: 3 (las tres m5 de la pierna coinciden con la dora m5)
    % akaDora: 1 (el m5R rojo de la pierna)
    % uraDora: 1 (el m6 de la escalera coincide con la ura dora m6)
    Yakus == [yakuHan(tanyao, 1), yakuHan(dora, 3), yakuHan(akaDora, 1), yakuHan(uraDora, 1)].

test(yakus_ordenados_sin_dora_no_agrega_yaku_dora) :-
    sinFlags(Situacion),
    once(yakusOrdenados([tanyao],
        [pareja(m2,m2), escC(m3,m4,m5), escC(p3,p4,p5), escC(s3,s4,s5), escC(m6,m7,m8)],
        Situacion, Yakus)),
    Yakus == [yakuHan(tanyao, 1)].

test(yakus_ordenados_yakuman_no_agrega_dora) :-
    sinFlags(situacion(VR, VJ, _, _, F)),
    once(yakusOrdenados([daisangen],
        [pareja(m2,m2), triC(r,r,r), triC(g,g,g), triC(wh,wh,wh), escC(s3,s4,s5)],
        situacion(VR, VJ, [r], [], F), Yakus)),
    Yakus == [yakuHan(daisangen, 13)].

% ---- resultadoDeVictoria/5: extremo a extremo ----

test(resultado_mano_normal_tanyao_pinfu) :-
    % Esta mano también forma sanshokuDoujun (3-4-5 en los tres palos),
    % además de pinfu y tanyao.
    sinFlags(Situacion),
    once(resultadoDeVictoria(
        mano([m2,m2,m3,m4,m5,p3,p4,p5,s3,s4,s5,m6,m7,m8], []),
        m5, ron, Situacion,
        resultado(Yakus, Han, Fu, Nivel, Pago))),
    Yakus == [yakuHan(pinfu, 1), yakuHan(tanyao, 1), yakuHan(sanshokuDoujun, 2)],
    Han == 4, Fu == 30, Nivel == sinNombre,
    Pago == pago(7700).

test(resultado_llega_a_una_mano_con_ankan) :-
    % Regresión: un kanC (ankan) declarado en la segunda lista de Mano
    % tiene que poder llegar hasta el resultado final (antes, solo se
    % aceptaban ahí juegos llamada/1, y kanC no lo es).
    sinFlags(Situacion),
    once(resultadoDeVictoria(
        mano([m2,m2,m3,m4,m5,p3,p4,p5,s3,s4,s5], [kanC(wh,wh,wh,wh)]),
        m3, ron, Situacion,
        resultado(Yakus, _, _, _, _))),
    memberchk(yakuHan(haku, 1), Yakus).

test(resultado_falla_sin_ningun_yaku) :-
    sinFlags(Situacion),
    \+ resultadoDeVictoria(
        mano([m1,m1,m2,m3,m4,p5,p6,p7,s2,s3,s4,n,n,n], []),
        m4, ron, Situacion,
        _).

test(resultado_elige_la_descomposicion_de_mayor_pago) :-
    % Las mismas 14 fichas admiten tanto una lectura chiitoitsu (2 han) como
    % lecturas estándar con ryanpeikou (3 han) + pinfu + tanyao: la segunda
    % da más puntos, así que resultadoDeVictoria/5 debe preferirla.
    sinFlags(Situacion),
    once(resultadoDeVictoria(
        mano([m2,m2,m3,m3,m4,m4,m5,m5,m6,m6,m7,m7,m8,m8], []),
        m2, ron, Situacion,
        resultado(Yakus, _, _, _, _))),
    \+ memberchk(yakuHan(chiitoitsu, _), Yakus).

% ---- riichiAbierto (open riichi) y reglas de la casa (resultadoDeVictoria/6) ----

% mano cuyo único yaku posible es el riichi que se declare: m1 impide
% tanyao y la espera kanchan (6-8 esperando 7) impide pinfu.
manoSoloRiichi(mano([m1,m1,m2,m3,m4,p2,p3,p4,s6,s7,s8,m6,m7,m8], [])).

test(resultado_riichi_abierto_vale_2_han) :-
    manoSoloRiichi(Mano),
    once(resultadoDeVictoria(Mano, m7, ron, situacion(este, sur, [], [], [riichiAbierto]),
        resultado(Yakus, Han, Fu, Nivel, Pago))),
    % 20 + 10 (menzen ron) + 2 (kanchan) = 32 -> 40 fu; 40 * 2^4 * 4 = 2560 -> 2600
    Yakus == [yakuHan(riichiAbierto, 2)],
    Han == 2, Fu == 40, Nivel == sinNombre,
    Pago == pago(2600).

test(resultado_riichi_abierto_dealer) :-
    manoSoloRiichi(Mano),
    once(resultadoDeVictoria(Mano, m7, ron, situacion(este, este, [], [], [riichiAbierto]),
        resultado(_, 2, 40, _, Pago))),
    % 40 * 2^4 * 6 = 3840 -> 3900
    Pago == pago(3900).

test(resultado_riichi_abierto_con_otros_yakus) :-
    once(resultadoDeVictoria(
        mano([m2,m2,m3,m4,p3,p4,p5,s3,s4,s5,m6,m7,m8,m5], []),
        m5, ron, situacion(este, sur, [], [], [riichiAbierto]),
        resultado(Yakus, Han, Fu, Nivel, Pago))),
    % riichiAbierto(2) + pinfu(1) + tanyao(1) + sanshokuDoujun(2) = 6 han
    Yakus == [yakuHan(riichiAbierto, 2), yakuHan(pinfu, 1), yakuHan(tanyao, 1), yakuHan(sanshokuDoujun, 2)],
    Han == 6, Fu == 30, Nivel == haneman,
    Pago == pago(12000).

test(resultado_riichi_abierto_con_ippatsu_y_ura_dora) :-
    manoSoloRiichi(Mano),
    once(resultadoDeVictoria(Mano, m7, ron, situacion(este, sur, [], [s7], [riichiAbierto, ippatsu]),
        resultado(Yakus, Han, _, _, _))),
    Yakus == [yakuHan(ippatsu, 1), yakuHan(riichiAbierto, 2), yakuHan(uraDora, 1)],
    Han == 4.

test(resultado_riichi_abierto_nunca_junto_a_riichi) :-
    manoSoloRiichi(Mano),
    once(resultadoDeVictoria(Mano, m7, ron, situacion(este, sur, [], [], [riichiAbierto]),
        resultado(Yakus, _, _, _, _))),
    \+ memberchk(yakuHan(riichi, _), Yakus),
    \+ memberchk(yakuHan(dobleRiichi, _), Yakus).

test(resultado_regla_hace_yakuman_el_ron_con_riichi_abierto) :-
    manoSoloRiichi(Mano),
    once(resultadoDeVictoria(Mano, m7, ron, situacion(este, sur, [m1], [s7], [riichiAbierto, ippatsu]),
        [riichiAbiertoRonYakuman],
        resultado(Yakus, Han, Fu, Nivel, Pago))),
    % como todo yakuman, anula ippatsu y la dora, y el fu queda en 0:
    Yakus == [yakuHan(riichiAbiertoRon, 13)],
    Han == 13, Fu == 0, Nivel == yakuman,
    Pago == pago(32000).

test(resultado_regla_yakuman_dealer) :-
    manoSoloRiichi(Mano),
    once(resultadoDeVictoria(Mano, m7, ron, situacion(este, este, [], [], [riichiAbierto]),
        [riichiAbiertoRonYakuman], resultado(_, _, _, yakuman, Pago))),
    Pago == pago(48000).

test(resultado_regla_yakuman_se_suma_a_otro_yakuman) :-
    % daisangen (cerrado, tanki en p5 para no formar suuAnkou) + riichiAbiertoRon:
    once(resultadoDeVictoria(
        mano([r,r,r,g,g,g,wh,wh,wh,m2,m3,m4,p5,p5], []),
        p5, ron, situacion(este, sur, [], [], [riichiAbierto]),
        [riichiAbiertoRonYakuman],
        resultado(Yakus, Han, Fu, Nivel, Pago))),
    Yakus == [yakuHan(daisangen, 13), yakuHan(riichiAbiertoRon, 13)],
    Han == 26, Fu == 0, Nivel == dobleYakuman,
    Pago == pago(64000).

test(resultado_regla_no_afecta_al_tsumo) :-
    manoSoloRiichi(Mano),
    Sit = situacion(este, sur, [], [], [riichiAbierto]),
    once(resultadoDeVictoria(Mano, m7, tsumo, Sit, [riichiAbiertoRonYakuman], ConRegla)),
    once(resultadoDeVictoria(Mano, m7, tsumo, Sit, SinRegla)),
    ConRegla == SinRegla,
    % riichiAbierto(2) + menzenTsumo(1) = 3 han; 20 + 2 (tsumo) + 2 (kanchan) -> 30 fu
    ConRegla = resultado(Yakus, 3, 30, sinNombre, pagoTsumo(1000, 2000)),
    Yakus == [yakuHan(menzenTsumo, 1), yakuHan(riichiAbierto, 2)].

test(resultado_regla_sin_riichi_abierto_no_hace_nada) :-
    manoSoloRiichi(Mano),
    Sit = situacion(este, sur, [], [], [riichi]),
    once(resultadoDeVictoria(Mano, m7, ron, Sit, [riichiAbiertoRonYakuman], ConRegla)),
    once(resultadoDeVictoria(Mano, m7, ron, Sit, SinRegla)),
    ConRegla == SinRegla.

test(resultado_5_equivale_a_6_sin_reglas) :-
    Mano = mano([m2,m2,m3,m4,p3,p4,p5,s3,s4,s5,m6,m7,m8,m5], []),
    Sit = situacion(este, sur, [m2], [s4], [riichi, ippatsu]),
    once(resultadoDeVictoria(Mano, m5, ron, Sit, R5)),
    once(resultadoDeVictoria(Mano, m5, ron, Sit, [], R6)),
    R5 == R6,
    % riichi + ippatsu + pinfu + tanyao + sanshokuDoujun(2) + 2 dora (el par m2) + 1 ura dora = 9 han
    R5 = resultado(_, 9, 30, baiman, pago(16000)).

% ---- dobles yakuman ----

manoSuuAnkou(mano([m2,m2,m2,p3,p3,p3,s7,s7,s7,s4,s4,s4,p5,p5], [])).
manoKokushi(mano([m1,m1,m9,p1,p9,s1,s9,e,s,w,n,wh,g,r], [])).
manoChuuren(mano([m1,m1,m1,m2,m3,m4,m5,m5,m6,m7,m8,m9,m9,m9], [])).

test(resultado_suuAnkouTanki_doble_yakuman_ron) :-
    manoSuuAnkou(Mano), sinFlags(Sit),
    once(resultadoDeVictoria(Mano, p5, ron, Sit, [], R, D)),
    R == resultado([yakuHan(suuAnkouTanki, 26)], 26, 0, dobleYakuman, pago(64000)),
    D == [].

test(resultado_suuAnkouTanki_tsumo_dealer) :-
    manoSuuAnkou(Mano),
    once(resultadoDeVictoria(Mano, p5, tsumo, situacion(este, este, [], [], []), R)),
    R == resultado([yakuHan(suuAnkouTanki, 26)], 26, 0, dobleYakuman, pagoTsumoDealer(32000)).

test(resultado_suuAnkou_shanpon_tsumo_es_simple) :-
    manoSuuAnkou(Mano), sinFlags(Sit),
    once(resultadoDeVictoria(Mano, m2, tsumo, Sit, R)),
    R == resultado([yakuHan(suuAnkou, 13)], 13, 0, yakuman, pagoTsumo(8000, 16000)).

test(resultado_suuAnkou_shanpon_ron_no_es_yakuman) :-
    % el ron completa la tripla de m2: quedan tres ocultas (sanAnkou) +
    % toitoi + tanyao = 5 han. Fu: 20 + 10 + 2 (m2, abierta por el ron) +
    % 4 + 4 + 4 = 44 -> 50.
    manoSuuAnkou(Mano), sinFlags(Sit),
    once(resultadoDeVictoria(Mano, m2, ron, Sit, [], R, D)),
    R == resultado([yakuHan(tanyao, 1), yakuHan(toitoi, 2), yakuHan(sanAnkou, 2)], 5, 50, mangan, pago(8000)),
    D == [fuParte(fuBase, 20), fuParte(menzenRon, 10),
          fuParte(juegoCompletadoPorRon(triC(m2,m2,m2)), 2), fuParte(juego(triC(p3,p3,p3)), 4),
          fuParte(juego(triC(s4,s4,s4)), 4), fuParte(juego(triC(s7,s7,s7)), 4),
          fuParte(redondeo, 6)].

test(resultado_kokushiMusouJuusanmen_doble_yakuman) :-
    manoKokushi(Mano), sinFlags(Sit),
    once(resultadoDeVictoria(Mano, m1, ron, Sit, R)),
    R == resultado([yakuHan(kokushiMusouJuusanmen, 26)], 26, 0, dobleYakuman, pago(64000)).

test(resultado_kokushiMusou_sin_espera_de_trece_lados_es_simple) :-
    manoKokushi(Mano), sinFlags(Sit),
    once(resultadoDeVictoria(Mano, r, ron, Sit, R)),
    R == resultado([yakuHan(kokushiMusou, 13)], 13, 0, yakuman, pago(32000)).

test(resultado_junseiChuurenPoutou_doble_yakuman) :-
    manoChuuren(Mano), sinFlags(Sit),
    once(resultadoDeVictoria(Mano, m5, ron, Sit, R)),
    R == resultado([yakuHan(junseiChuurenPoutou, 26)], 26, 0, dobleYakuman, pago(64000)).

test(resultado_junseiChuurenPoutou_tsumo_dealer) :-
    manoChuuren(Mano),
    once(resultadoDeVictoria(Mano, m5, tsumo, situacion(este, este, [], [], []), R)),
    R == resultado([yakuHan(junseiChuurenPoutou, 26)], 26, 0, dobleYakuman, pagoTsumoDealer(32000)).

test(resultado_chuurenPoutou_sin_nueve_lados_es_simple) :-
    manoChuuren(Mano), sinFlags(Sit),
    once(resultadoDeVictoria(Mano, m2, ron, Sit, R)),
    R == resultado([yakuHan(chuurenPoutou, 13)], 13, 0, yakuman, pago(32000)).

test(resultado_daisuushii_doble_yakuman) :-
    % con un pon, solo quedan tres triplas ocultas: no hay suu'ankou.
    sinFlags(Sit),
    once(resultadoDeVictoria(mano([s,s,s,w,w,w,n,n,n,p5,p5], [pon(e,e,e)]), p5, ron, Sit, R)),
    R == resultado([yakuHan(daisuushii, 26)], 26, 0, dobleYakuman, pago(64000)).

test(resultado_shousuushii_sigue_siendo_simple) :-
    sinFlags(Sit),
    once(resultadoDeVictoria(mano([s,s,s,w,w,w,n,n,p5,p5,p5], [pon(e,e,e)]), p5, ron, Sit, R)),
    R == resultado([yakuHan(shousuushii, 13)], 13, 0, yakuman, pago(32000)).

test(resultado_daisuushii_mas_tsuuiisou_triple_yakuman) :-
    sinFlags(Sit),
    once(resultadoDeVictoria(mano([s,s,s,w,w,w,n,n,n,wh,wh], [pon(e,e,e)]), wh, ron, Sit, R)),
    R == resultado([yakuHan(daisuushii, 26), yakuHan(tsuuiisou, 13)], 39, 0, tripleYakuman, pago(96000)).

test(resultado_dos_dobles_yakuman_4x) :-
    % cuatro triplas ocultas de viento con espera tanki: suuAnkouTanki +
    % daisuushii = 4 yakuman.
    sinFlags(Sit),
    once(resultadoDeVictoria(mano([e,e,e,s,s,s,w,w,w,n,n,n,p5,p5], []), p5, ron, Sit, R)),
    R == resultado([yakuHan(suuAnkouTanki, 26), yakuHan(daisuushii, 26)], 52, 0, '4xYakuman', pago(128000)).

test(resultado_doble_yakuman_mas_regla_de_la_casa) :-
    manoSuuAnkou(Mano),
    once(resultadoDeVictoria(Mano, p5, ron, situacion(este, sur, [], [], [riichiAbierto]),
        [riichiAbiertoRonYakuman], R)),
    R == resultado([yakuHan(suuAnkouTanki, 26), yakuHan(riichiAbiertoRon, 13)], 39, 0, tripleYakuman, pago(96000)).

% ---- resultadoDeVictoria/7: desglose de fu ----

%! sumaDeFu(+Desglose, -Suma) is det.
sumaDeFu(Desglose, Suma) :-
    findall(F, member(fuParte(_, F), Desglose), Fus),
    sum_list(Fus, Suma).

test(resultado_7_mismo_resultado_que_6) :-
    Mano = mano([m2,m2,m3,m4,p3,p4,p5,s3,s4,s5,m6,m7,m8,m5], []),
    Sit = situacion(este, sur, [m2], [s4], [riichi, ippatsu]),
    once(resultadoDeVictoria(Mano, m5, ron, Sit, [], R6)),
    once(resultadoDeVictoria(Mano, m5, ron, Sit, [], R7, D)),
    R6 == R7,
    D == [fuParte(fuBase, 20), fuParte(menzenRon, 10)].

test(resultado_desglose_kanchan_con_redondeo) :-
    manoSoloRiichi(Mano),
    once(resultadoDeVictoria(Mano, m7, ron, situacion(este, sur, [], [], [riichiAbierto]), [],
        resultado(_, _, 40, _, _), D)),
    D == [fuParte(fuBase, 20), fuParte(menzenRon, 10), fuParte(espera(kanchan), 2), fuParte(redondeo, 8)].

test(resultado_desglose_tanki_en_par_de_dragon) :-
    once(resultadoDeVictoria(mano([wh,wh,m2,m3,m4,p3,p4,p5,s6,s7,s8,s2,s3,s4], []), wh, ron,
        situacion(este, sur, [], [], [riichi]), [], resultado(_, _, Fu, _, _), D)),
    Fu == 40,
    D == [fuParte(fuBase, 20), fuParte(menzenRon, 10), fuParte(par(wh), 2), fuParte(espera(tanki), 2),
          fuParte(redondeo, 6)].

test(resultado_desglose_pinfu_tsumo) :-
    sinFlags(Sit),
    once(resultadoDeVictoria(mano([p5,p5,m2,m3,m4,p6,p7,p8,s2,s3,s4,s6,s7,s8], []), m2, tsumo,
        Sit, [], resultado(_, _, 20, _, _), D)),
    D == [fuParte(pinfuTsumo, 20)].

test(resultado_desglose_chiitoitsu) :-
    sinFlags(Sit),
    once(resultadoDeVictoria(mano([m1,m1,m4,m4,p2,p2,p5,p5,s3,s3,s7,s7,n,n], []), n, ron,
        Sit, [], resultado(_, _, 25, _, _), D)),
    D == [fuParte(chiitoitsu, 25)].

test(resultado_desglose_es_de_la_descomposicion_elegida) :-
    % m1 m2 m3 m3 m3 m3: el ron en m3 puede leerse como penchan en la
    % escalera (triC m3 cerrada: 4) o como shanpon en la tripla (abierta
    % por el ron: 2). Gana la primera (44 -> 50), y el desglose es el suyo.
    sinFlags(Sit),
    once(resultadoDeVictoria(mano([p5,p5,m3,m3,m3,m1,m2,m3,s2,s3,s4,wh,wh,wh], []), m3, ron,
        Sit, [], resultado(_, _, Fu, _, _), D)),
    Fu == 50,
    D == [fuParte(fuBase, 20), fuParte(menzenRon, 10), fuParte(juego(triC(m3,m3,m3)), 4),
          fuParte(juego(triC(wh,wh,wh)), 8), fuParte(espera(penchan), 2), fuParte(redondeo, 6)],
    sumaDeFu(D, Fu).

test(resultado_desglose_elige_entre_descomposiciones) :-
    % mismas fichas que resultado_elige_la_descomposicion_de_mayor_pago:
    % gana la lectura estándar (ryanpeikou + pinfu, 30 fu) sobre la de
    % chiitoitsu, y el desglose es el de esa lectura, no fuParte(chiitoitsu, 25).
    sinFlags(Sit),
    once(resultadoDeVictoria(mano([m2,m2,m3,m3,m4,m4,m5,m5,m6,m6,m7,m7,m8,m8], []), m2, ron,
        Sit, [], resultado(_, _, 30, _, _), D)),
    D == [fuParte(fuBase, 20), fuParte(menzenRon, 10)].

test(resultado_desglose_pinfu_abierto) :-
    sinFlags(Sit),
    once(resultadoDeVictoria(mano([m5,m5,s5,s6,s7,m6,m7,m8,m2,m3,m4], [chii(p2,p3,p4)]), m6, ron,
        Sit, [], resultado(_, _, 30, _, _), D)),
    D == [fuParte(fuBase, 20), fuParte(pinfuAbierto, 2), fuParte(redondeo, 8)].

test(resultado_desglose_yakuman_vacio) :-
    manoKokushi(Mano), sinFlags(Sit),
    once(resultadoDeVictoria(Mano, r, ron, Sit, [], resultado(_, _, 0, _, _), D)),
    D == [].

test(resultado_desglose_suma_el_fu_en_manos_variadas) :-
    forall(
        member(Mano-Ganadora-Modo-Sit, [
            mano([m2,m2,m3,m4,m5,p3,p4,p5,s3,s4,s5,m6,m7,m8], [])-m5-ron-situacion(este, sur, [], [], []),
            mano([m1,m1,m2,m3,m4,p2,p3,p4,s6,s7,s8,m6,m7,m8], [])-m7-tsumo-situacion(este, sur, [], [], [riichi]),
            mano([m2,m2,m3,m4,m5,p3,p4,p5,s3,s4,s5], [kanC(wh,wh,wh,wh)])-m3-ron-situacion(este, sur, [], [], []),
            mano([e,e,m2,m3,m4,p3,p4,p5], [pon(wh,wh,wh), kanA(s9,s9,s9,s9)])-e-ron-situacion(este, este, [], [], []),
            mano([n,n,n,m2,m3,m4,p7,p8,p9,s1,s2,s3,g,g], [])-p7-tsumo-situacion(sur, norte, [], [], [riichi])
        ]),
        ( once(resultadoDeVictoria(Mano, Ganadora, Modo, Sit, [], resultado(_, _, Fu, _, _), D)),
          sumaDeFu(D, Fu) )).

test(resultado_falla_con_regla_desconocida) :-
    manoSoloRiichi(Mano),
    \+ resultadoDeVictoria(Mano, m7, ron, situacion(este, sur, [], [], [riichiAbierto]),
        [riichiAbiertoRonYakuman, reglaInventada], _).

% ---- rinshan por kita (nukidora en sanma) ----
% Manos solo con pinzu, souzu y honores (las que existen en sanma). El
% motor no cuenta nukidora ni paga como en sanma: kita solo habilita
% rinshan sin kan (ver yaku(rinshan, ...) en yakus.pl).

manoTanyaoSinKan(mano([p5,p5,p2,p3,p4,p6,p7,p8,s2,s3,s4,s6,s6,s6], [])).

test(resultado_rinshan_por_kita_sin_kan) :-
    manoTanyaoSinKan(Mano),
    once(resultadoDeVictoria(Mano, p2, tsumo, situacion(este, sur, [], [], [rinshan, kita]), [], R, D)),
    % menzenTsumo + rinshan + tanyao = 3 han; 20 + 2 (tsumo) + 4 (s6 cerrada) -> 30 fu
    R == resultado([yakuHan(menzenTsumo, 1), yakuHan(rinshan, 1), yakuHan(tanyao, 1)], 3, 30,
                   sinNombre, pagoTsumo(1000, 2000)),
    D == [fuParte(fuBase, 20), fuParte(tsumo, 2), fuParte(juego(triC(s6,s6,s6)), 4), fuParte(redondeo, 4)].

test(resultado_rinshan_sin_kita_ni_kan_se_ignora) :-
    manoTanyaoSinKan(Mano),
    once(resultadoDeVictoria(Mano, p2, tsumo, situacion(este, sur, [], [], [rinshan]), [],
        resultado(Yakus, 2, 30, _, _), _)),
    Yakus == [yakuHan(menzenTsumo, 1), yakuHan(tanyao, 1)].

test(resultado_kita_solo_no_cambia_nada) :-
    manoTanyaoSinKan(Mano), sinFlags(Sit),
    once(resultadoDeVictoria(Mano, p2, tsumo, situacion(este, sur, [], [], [kita]), [], ConKita, DCon)),
    once(resultadoDeVictoria(Mano, p2, tsumo, Sit, [], SinKita, DSin)),
    ConKita == SinKita, DCon == DSin.

test(resultado_pinfu_y_rinshan_por_kita) :-
    % un pinfu tsumo sigue valiendo 20 fu aunque sea rinshan.
    once(resultadoDeVictoria(mano([p5,p5,p2,p3,p4,p6,p7,p8,s2,s3,s4,s6,s7,s8], []), p2, tsumo,
        situacion(este, sur, [], [], [rinshan, kita]), [], R, D)),
    R == resultado([yakuHan(menzenTsumo, 1), yakuHan(rinshan, 1), yakuHan(pinfu, 1), yakuHan(tanyao, 1)],
                   4, 20, sinNombre, pagoTsumo(1300, 2600)),
    D == [fuParte(pinfuTsumo, 20)].

test(resultado_chiitoitsu_y_rinshan_por_kita) :-
    once(resultadoDeVictoria(mano([m1,m1,m9,m9,p2,p2,p5,p5,s3,s3,s7,s7,wh,wh], []), wh, tsumo,
        situacion(este, sur, [], [], [rinshan, kita]), [], R, D)),
    R == resultado([yakuHan(menzenTsumo, 1), yakuHan(rinshan, 1), yakuHan(chiitoitsu, 2)],
                   4, 25, sinNombre, pagoTsumo(1600, 3200)),
    D == [fuParte(chiitoitsu, 25)].

test(resultado_rinshan_con_kan_no_cambia) :-
    % con un kan propio rinshan aplica igual que antes, con o sin kita.
    Mano = mano([p5,p5,p2,p3,p4,p6,p7,p8,s2,s3,s4], [kanC(s6,s6,s6,s6)]),
    once(resultadoDeVictoria(Mano, p2, tsumo, situacion(este, sur, [], [], [rinshan]), [], R1, _)),
    once(resultadoDeVictoria(Mano, p2, tsumo, situacion(este, sur, [], [], [rinshan, kita]), [], R2, _)),
    R1 = resultado(Yakus, _, _, _, _),
    memberchk(yakuHan(rinshan, 1), Yakus),
    R1 == R2.

:- end_tests(resultado).
