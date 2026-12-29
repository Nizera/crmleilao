-- One physical copy per finish and catalog code. Never expose allocations to clients.
alter table public.envelope_catalog drop constraint if exists envelope_catalog_id_check;
alter table public.envelope_catalog add constraint envelope_catalog_id_check check(id in ('desafiante','lendas','estrelas','natal','ano-novo'));
alter table public.envelope_units drop constraint if exists envelope_units_rarity_check;
alter table public.envelope_units add constraint envelope_units_rarity_check check(rarity in ('Lilás','Bronze','Prata','Dourada','Prizm','Gold Crumple'));

create table public.envelope_new_year_stock (
 finish text not null check(finish in ('Prizm','Gold Crumple')),
 code text not null,
 title text not null,
 order_id uuid references public.envelope_orders(id) on delete restrict,
 position integer,
 primary key(finish,code),
 unique(order_id,position),
 check ((order_id is null) = (position is null))
);
alter table public.envelope_new_year_stock enable row level security;
revoke all on public.envelope_new_year_stock from public,anon,authenticated,service_role;
grant select on public.envelope_new_year_stock to service_role;
insert into public.envelope_new_year_stock(finish,code,title) values

('Prizm','PAR1','PAR1 · Paraguai · Escudo'),
('Prizm','PAR2','PAR2 · Paraguai · Roberto Fernandez'),
('Prizm','PAR3','PAR3 · Paraguai · Orlando Gill'),
('Prizm','PAR4','PAR4 · Paraguai · Gustavo Gomez'),
('Prizm','PAR5','PAR5 · Paraguai · Fabián Balbuena'),
('Prizm','PAR6','PAR6 · Paraguai · Juan José Cáceres'),
('Prizm','PAR7','PAR7 · Paraguai · Omar Alderete'),
('Prizm','PAR8','PAR8 · Paraguai · Junior Alonso'),
('Prizm','PAR9','PAR9 · Paraguai · Mathías Villasanti'),
('Prizm','PAR10','PAR10 · Paraguai · Diego Gomez'),
('Prizm','PAR11','PAR11 · Paraguai · Damián Bobadilla'),
('Prizm','PAR12','PAR12 · Paraguai · Andres Cubas'),
('Prizm','PAR13','PAR13 · Paraguai · Seleção'),
('Prizm','PAR14','PAR14 · Paraguai · Matias Galarza Fonda'),
('Prizm','PAR15','PAR15 · Paraguai · Julio Enciso'),
('Prizm','PAR16','PAR16 · Paraguai · Alejandro Romero Gamarra'),
('Prizm','PAR17','PAR17 · Paraguai · Miguel Almirón'),
('Prizm','PAR18','PAR18 · Paraguai · Ramon Sosa'),
('Prizm','PAR19','PAR19 · Paraguai · Angel Romero'),
('Prizm','PAR20','PAR20 · Paraguai · Antonio Sanabria'),
('Prizm','TUR1','TUR1 · Turquia · Escudo'),
('Prizm','TUR2','TUR2 · Turquia · Ugurcan Cakir'),
('Prizm','TUR3','TUR3 · Turquia · Mert Muldur'),
('Prizm','TUR4','TUR4 · Turquia · Zeki Celik'),
('Prizm','TUR5','TUR5 · Turquia · Abdulkerim Bardakci'),
('Prizm','TUR6','TUR6 · Turquia · Caglar Soyuncu'),
('Prizm','TUR7','TUR7 · Turquia · Merih Demiral'),
('Prizm','TUR8','TUR8 · Turquia · Ferdi Kadioglu'),
('Prizm','TUR9','TUR9 · Turquia · Kaan Ayhan'),
('Prizm','TUR10','TUR10 · Turquia · Ismail Yuksek'),
('Prizm','TUR11','TUR11 · Turquia · Hakan Calhanoglu'),
('Prizm','TUR12','TUR12 · Turquia · Orkun Kokcu'),
('Prizm','TUR13','TUR13 · Turquia · Seleção'),
('Prizm','TUR14','TUR14 · Turquia · Arda Guler'),
('Prizm','TUR15','TUR15 · Turquia · Irfan Can Kahveci'),
('Prizm','TUR16','TUR16 · Turquia · Yunus Akgun'),
('Prizm','TUR17','TUR17 · Turquia · Can Uzun'),
('Prizm','TUR18','TUR18 · Turquia · Baris Alper Yilmaz'),
('Prizm','TUR19','TUR19 · Turquia · Kerem Akturkoglu'),
('Prizm','TUR20','TUR20 · Turquia · Kenan Yildiz'),
('Prizm','ECU1','ECU1 · Equador · Escudo'),
('Prizm','ECU2','ECU2 · Equador · Hernán Galíndez'),
('Prizm','ECU3','ECU3 · Equador · Gonzalo Valle'),
('Prizm','ECU4','ECU4 · Equador · Piero Hincapié'),
('Prizm','ECU5','ECU5 · Equador · Pervis Estupiñán'),
('Prizm','ECU6','ECU6 · Equador · Willian Pacho'),
('Prizm','ECU7','ECU7 · Equador · Ángelo Preciado'),
('Prizm','ECU8','ECU8 · Equador · Joel Ordóñez'),
('Prizm','ECU9','ECU9 · Equador · Moises Caicedo'),
('Prizm','ECU10','ECU10 · Equador · Alan Franco'),
('Prizm','ECU11','ECU11 · Equador · Kendry Paez'),
('Prizm','ECU12','ECU12 · Equador · Pedro Vite'),
('Prizm','ECU13','ECU13 · Equador · Seleção'),
('Prizm','ECU14','ECU14 · Equador · John Veboah'),
('Prizm','ECU15','ECU15 · Equador · Leonardo Campana'),
('Prizm','ECU16','ECU16 · Equador · Gonzalo Plata'),
('Prizm','ECU17','ECU17 · Equador · Nilson Angulo'),
('Prizm','ECU18','ECU18 · Equador · Alan Minda'),
('Prizm','ECU19','ECU19 · Equador · Kevin Rodriguez'),
('Prizm','ECU20','ECU20 · Equador · Enner Valencia'),
('Prizm','MEX1','MEX1 · México · Escudo'),
('Prizm','MEX2','MEX2 · México · Luis Malagón'),
('Prizm','MEX3','MEX3 · México · Johan Vasquez'),
('Prizm','MEX4','MEX4 · México · Jorge Sánchez'),
('Prizm','MEX5','MEX5 · México · Cesar Montes'),
('Prizm','MEX6','MEX6 · México · Jesus Gallardo'),
('Prizm','MEX7','MEX7 · México · Israel Reyes'),
('Prizm','MEX8','MEX8 · México · Diego Lainez'),
('Prizm','MEX9','MEX9 · México · Carlos Rodriguez'),
('Prizm','MEX10','MEX10 · México · Edson Alvarez'),
('Prizm','MEX11','MEX11 · México · Orbelin Pineda'),
('Prizm','MEX12','MEX12 · México · Marcel Ruiz'),
('Prizm','MEX13','MEX13 · México · Seleção'),
('Prizm','MEX14','MEX14 · México · Érick Sánchez'),
('Prizm','MEX15','MEX15 · México · Hirving Lozano'),
('Prizm','MEX16','MEX16 · México · Santiago Giménez'),
('Prizm','MEX17','MEX17 · México · Raúl Jiménez'),
('Prizm','MEX18','MEX18 · México · Alexis Vega'),
('Prizm','MEX19','MEX19 · México · Roberto Alvarado'),
('Prizm','MEX20','MEX20 · México · Cesar Huerta'),
('Prizm','BIH1','BIH1 · Bósnia e Herzegovina · Escudo'),
('Prizm','BIH2','BIH2 · Bósnia e Herzegovina · Nikola Vasilj'),
('Prizm','BIH3','BIH3 · Bósnia e Herzegovina · Amer Dedic'),
('Prizm','BIH4','BIH4 · Bósnia e Herzegovina · Sead Kolasinac'),
('Prizm','BIH5','BIH5 · Bósnia e Herzegovina · Tarik Muharemovic'),
('Prizm','BIH6','BIH6 · Bósnia e Herzegovina · Nihad Mujakic'),
('Prizm','BIH7','BIH7 · Bósnia e Herzegovina · Nikola Katic'),
('Prizm','BIH8','BIH8 · Bósnia e Herzegovina · Amir Hadziahmetovic'),
('Prizm','BIH9','BIH9 · Bósnia e Herzegovina · Benjamin Tahirovic'),
('Prizm','BIH10','BIH10 · Bósnia e Herzegovina · Armin Gigovic'),
('Prizm','BIH11','BIH11 · Bósnia e Herzegovina · Ivan Sunjic'),
('Prizm','BIH12','BIH12 · Bósnia e Herzegovina · Ivan Basic'),
('Prizm','BIH13','BIH13 · Bósnia e Herzegovina · Seleção'),
('Prizm','BIH14','BIH14 · Bósnia e Herzegovina · Dzenis Burnic'),
('Prizm','BIH15','BIH15 · Bósnia e Herzegovina · Esmir Bajraktarevic'),
('Prizm','BIH16','BIH16 · Bósnia e Herzegovina · Amar Memic'),
('Prizm','BIH17','BIH17 · Bósnia e Herzegovina · Ermedin Demirovic'),
('Prizm','BIH18','BIH18 · Bósnia e Herzegovina · Edin Dzeko'),
('Prizm','BIH19','BIH19 · Bósnia e Herzegovina · Samed Bazdar'),
('Prizm','BIH20','BIH20 · Bósnia e Herzegovina · Haris Tabakovic'),
('Prizm','SCO1','SCO1 · Escócia · Escudo'),
('Prizm','SCO2','SCO2 · Escócia · Angus Gunn'),
('Prizm','SCO3','SCO3 · Escócia · Jack Hendry'),
('Prizm','SCO4','SCO4 · Escócia · Kieran Tierney'),
('Prizm','SCO5','SCO5 · Escócia · Aaron Hickey'),
('Prizm','SCO6','SCO6 · Escócia · Andrew Robertson'),
('Prizm','SCO7','SCO7 · Escócia · Scott McKenna'),
('Prizm','SCO8','SCO8 · Escócia · John Souttar'),
('Prizm','SCO9','SCO9 · Escócia · Anthony Ralston'),
('Prizm','SCO10','SCO10 · Escócia · Grant Hanley'),
('Prizm','SCO11','SCO11 · Escócia · Scott McTominay'),
('Prizm','SCO12','SCO12 · Escócia · Billy Gilmour'),
('Prizm','SCO13','SCO13 · Escócia · Seleção'),
('Prizm','SCO14','SCO14 · Escócia · Lewis Ferguson'),
('Prizm','SCO15','SCO15 · Escócia · Ryan Christie'),
('Prizm','SCO16','SCO16 · Escócia · Kenny McLean'),
('Prizm','SCO17','SCO17 · Escócia · John McGinn'),
('Prizm','SCO18','SCO18 · Escócia · Lyndon Dykes'),
('Prizm','SCO19','SCO19 · Escócia · Che Adams'),
('Prizm','SCO20','SCO20 · Escócia · Ben Gannon-Doak'),
('Prizm','CZE1','CZE1 · República Tcheca · Escudo'),
('Prizm','CZE2','CZE2 · República Tcheca · Matej Kovar'),
('Prizm','CZE3','CZE3 · República Tcheca · Jindrich Stanek'),
('Prizm','CZE4','CZE4 · República Tcheca · Ladislav Krejci'),
('Prizm','CZE5','CZE5 · República Tcheca · Vladimir Coufal'),
('Prizm','CZE6','CZE6 · República Tcheca · Jaroslav Zeleny'),
('Prizm','CZE7','CZE7 · República Tcheca · Tomas Holes'),
('Prizm','CZE8','CZE8 · República Tcheca · David Zima'),
('Prizm','CZE9','CZE9 · República Tcheca · Michal Sadilek'),
('Prizm','CZE10','CZE10 · República Tcheca · Lukas Provod'),
('Prizm','CZE11','CZE11 · República Tcheca · Lukas Cerv'),
('Prizm','CZE12','CZE12 · República Tcheca · Tomas Soucek'),
('Prizm','CZE13','CZE13 · República Tcheca · Seleção'),
('Prizm','CZE14','CZE14 · República Tcheca · Pavel Sulc'),
('Prizm','CZE15','CZE15 · República Tcheca · Matej Vydra'),
('Prizm','CZE16','CZE16 · República Tcheca · Vasil Kusej'),
('Prizm','CZE17','CZE17 · República Tcheca · Tomas Chory'),
('Prizm','CZE18','CZE18 · República Tcheca · Vaclav Cerny'),
('Prizm','CZE19','CZE19 · República Tcheca · Adam Hlozek'),
('Prizm','CZE20','CZE20 · República Tcheca · Patrik Schick'),
('Prizm','TUN1','TUN1 · Tunísia · Escudo'),
('Prizm','TUN2','TUN2 · Tunísia · Bechir Ben Said'),
('Prizm','TUN3','TUN3 · Tunísia · Aymen Dahmen'),
('Prizm','TUN4','TUN4 · Tunísia · Yan Valery'),
('Prizm','TUN5','TUN5 · Tunísia · Montassar Talbi'),
('Prizm','TUN6','TUN6 · Tunísia · Yassine Meriah'),
('Prizm','TUN7','TUN7 · Tunísia · Ali Abdi'),
('Prizm','TUN8','TUN8 · Tunísia · Dylan Bronn'),
('Prizm','TUN9','TUN9 · Tunísia · Ellyes Skhiri'),
('Prizm','TUN10','TUN10 · Tunísia · Aissa Laidouni'),
('Prizm','TUN11','TUN11 · Tunísia · Ferjani Sassi'),
('Prizm','TUN12','TUN12 · Tunísia · Mohamed Ali Ben Romdhane'),
('Prizm','TUN13','TUN13 · Tunísia · Seleção'),
('Prizm','TUN14','TUN14 · Tunísia · Hannibal Mejbri'),
('Prizm','TUN15','TUN15 · Tunísia · Elias Achouri'),
('Prizm','TUN16','TUN16 · Tunísia · Elias Saad'),
('Prizm','TUN17','TUN17 · Tunísia · Hazem Mastouri'),
('Prizm','TUN18','TUN18 · Tunísia · Ismael Gharbi'),
('Prizm','TUN19','TUN19 · Tunísia · Sayfallah Ltaief'),
('Prizm','TUN20','TUN20 · Tunísia · Naim Sliti'),
('Gold Crumple','JPN1','JPN1 · Japão · Escudo'),
('Gold Crumple','JPN2','JPN2 · Japão · Zion Suzuki'),
('Gold Crumple','JPN3','JPN3 · Japão · Henry Heroki Mochizuki'),
('Gold Crumple','JPN4','JPN4 · Japão · Ayumu Seko'),
('Gold Crumple','JPN5','JPN5 · Japão · Junnosuke Suzuki'),
('Gold Crumple','JPN6','JPN6 · Japão · Shogo Taniguchi'),
('Gold Crumple','JPN7','JPN7 · Japão · Tsuyoshi Watanabe'),
('Gold Crumple','JPN8','JPN8 · Japão · Kaishu Sano'),
('Gold Crumple','JPN9','JPN9 · Japão · Yuki Soma'),
('Gold Crumple','JPN10','JPN10 · Japão · Ao Tanaka'),
('Gold Crumple','JPN11','JPN11 · Japão · Daichi Kamada'),
('Gold Crumple','JPN12','JPN12 · Japão · Takefusa Kubo'),
('Gold Crumple','JPN13','JPN13 · Japão · Seleção'),
('Gold Crumple','JPN14','JPN14 · Japão · Ritsu Doan'),
('Gold Crumple','JPN15','JPN15 · Japão · Keito Nakamura'),
('Gold Crumple','JPN16','JPN16 · Japão · Takumi Minamino'),
('Gold Crumple','JPN17','JPN17 · Japão · Shuto Machino'),
('Gold Crumple','JPN18','JPN18 · Japão · Junya Ito'),
('Gold Crumple','JPN19','JPN19 · Japão · Koki Ogawa'),
('Gold Crumple','JPN20','JPN20 · Japão · Ayase Ueda'),
('Gold Crumple','SWE1','SWE1 · Suécia · Escudo'),
('Gold Crumple','SWE2','SWE2 · Suécia · Victor Johansson'),
('Gold Crumple','SWE3','SWE3 · Suécia · Isak Hien'),
('Gold Crumple','SWE4','SWE4 · Suécia · Gabriel Gudmundsson'),
('Gold Crumple','SWE5','SWE5 · Suécia · Emil Holm'),
('Gold Crumple','SWE6','SWE6 · Suécia · Victor Nilsson Lindelöf'),
('Gold Crumple','SWE7','SWE7 · Suécia · Gustaf Lagerbielke'),
('Gold Crumple','SWE8','SWE8 · Suécia · Lucas Bergvall'),
('Gold Crumple','SWE9','SWE9 · Suécia · Hugo Larsson'),
('Gold Crumple','SWE10','SWE10 · Suécia · Jesper Karlström'),
('Gold Crumple','SWE11','SWE11 · Suécia · Yasin Ayari'),
('Gold Crumple','SWE12','SWE12 · Suécia · Mattias Svanberg'),
('Gold Crumple','SWE13','SWE13 · Suécia · Seleção'),
('Gold Crumple','SWE14','SWE14 · Suécia · Daniel Svensson'),
('Gold Crumple','SWE15','SWE15 · Suécia · Ken Sema'),
('Gold Crumple','SWE16','SWE16 · Suécia · Roony Bardghji'),
('Gold Crumple','SWE17','SWE17 · Suécia · Dejan Kulusevski'),
('Gold Crumple','SWE18','SWE18 · Suécia · Anthony Elanga'),
('Gold Crumple','SWE19','SWE19 · Suécia · Alexander Isak'),
('Gold Crumple','SWE20','SWE20 · Suécia · Viktor Gyökeres'),
('Gold Crumple','COD1','COD1 · RD Congo · Escudo'),
('Gold Crumple','COD2','COD2 · RD Congo · Lionel Mpasi'),
('Gold Crumple','COD3','COD3 · RD Congo · Aaron Wan-Bissaka'),
('Gold Crumple','COD4','COD4 · RD Congo · Axel Tuanzebe'),
('Gold Crumple','COD5','COD5 · RD Congo · Arthur Masuaku'),
('Gold Crumple','COD6','COD6 · RD Congo · Chancel Mbemba'),
('Gold Crumple','COD7','COD7 · RD Congo · Joris Kayembe'),
('Gold Crumple','COD8','COD8 · RD Congo · Charles Pickel'),
('Gold Crumple','COD9','COD9 · RD Congo · Ngal''ayel Mukau'),
('Gold Crumple','COD10','COD10 · RD Congo · Edo Kayembe'),
('Gold Crumple','COD11','COD11 · RD Congo · Samuel Moutoussamy'),
('Gold Crumple','COD12','COD12 · RD Congo · Noah Sadiki'),
('Gold Crumple','COD13','COD13 · RD Congo · Seleção'),
('Gold Crumple','COD14','COD14 · RD Congo · Théo Bongonda'),
('Gold Crumple','COD15','COD15 · RD Congo · Meschak Elia'),
('Gold Crumple','COD16','COD16 · RD Congo · Yoane Wissa'),
('Gold Crumple','COD17','COD17 · RD Congo · Brian Cipenga'),
('Gold Crumple','COD18','COD18 · RD Congo · Fiston Mayele'),
('Gold Crumple','COD19','COD19 · RD Congo · Cédric Bakambu'),
('Gold Crumple','COD20','COD20 · RD Congo · Nathanaël Mbuku'),
('Gold Crumple','ALG1','ALG1 · Argélia · Escudo'),
('Gold Crumple','ALG2','ALG2 · Argélia · Alexis Guendouz'),
('Gold Crumple','ALG3','ALG3 · Argélia · Ramy Bensebaini'),
('Gold Crumple','ALG4','ALG4 · Argélia · Youcef Atal'),
('Gold Crumple','ALG5','ALG5 · Argélia · Rayan Aït-Nouri'),
('Gold Crumple','ALG6','ALG6 · Argélia · Mohamed Amine Tougai'),
('Gold Crumple','ALG7','ALG7 · Argélia · Aïssa Mandi'),
('Gold Crumple','ALG8','ALG8 · Argélia · Ismael Bennacer'),
('Gold Crumple','ALG9','ALG9 · Argélia · Houssem Aquar'),
('Gold Crumple','ALG10','ALG10 · Argélia · Hicham Boudaoui'),
('Gold Crumple','ALG11','ALG11 · Argélia · Ramiz Zerrouki'),
('Gold Crumple','ALG12','ALG12 · Argélia · Nabil Bentalab'),
('Gold Crumple','ALG13','ALG13 · Argélia · Seleção'),
('Gold Crumple','ALG14','ALG14 · Argélia · Farés Chaibi'),
('Gold Crumple','ALG15','ALG15 · Argélia · Riyad Mahrez'),
('Gold Crumple','ALG16','ALG16 · Argélia · Said Benrahma'),
('Gold Crumple','ALG17','ALG17 · Argélia · Anis Hadj Moussa'),
('Gold Crumple','ALG18','ALG18 · Argélia · Amine Gouiri'),
('Gold Crumple','ALG19','ALG19 · Argélia · Baghdad Bounedjah'),
('Gold Crumple','ALG20','ALG20 · Argélia · Mohammed Amoura'),
('Gold Crumple','BIH1','BIH1 · Bósnia e Herzegovina · Escudo'),
('Gold Crumple','BIH2','BIH2 · Bósnia e Herzegovina · Nikola Vasilj'),
('Gold Crumple','BIH3','BIH3 · Bósnia e Herzegovina · Amer Dedic'),
('Gold Crumple','BIH4','BIH4 · Bósnia e Herzegovina · Sead Kolasinac'),
('Gold Crumple','BIH5','BIH5 · Bósnia e Herzegovina · Tarik Muharemovic'),
('Gold Crumple','BIH6','BIH6 · Bósnia e Herzegovina · Nihad Mujakic'),
('Gold Crumple','BIH7','BIH7 · Bósnia e Herzegovina · Nikola Katic'),
('Gold Crumple','BIH8','BIH8 · Bósnia e Herzegovina · Amir Hadziahmetovic'),
('Gold Crumple','BIH9','BIH9 · Bósnia e Herzegovina · Benjamin Tahirovic'),
('Gold Crumple','BIH10','BIH10 · Bósnia e Herzegovina · Armin Gigovic'),
('Gold Crumple','BIH11','BIH11 · Bósnia e Herzegovina · Ivan Sunjic'),
('Gold Crumple','BIH12','BIH12 · Bósnia e Herzegovina · Ivan Basic'),
('Gold Crumple','BIH13','BIH13 · Bósnia e Herzegovina · Seleção'),
('Gold Crumple','BIH14','BIH14 · Bósnia e Herzegovina · Dzenis Burnic'),
('Gold Crumple','BIH15','BIH15 · Bósnia e Herzegovina · Esmir Bajraktarevic'),
('Gold Crumple','BIH16','BIH16 · Bósnia e Herzegovina · Amar Memic'),
('Gold Crumple','BIH17','BIH17 · Bósnia e Herzegovina · Ermedin Demirovic'),
('Gold Crumple','BIH18','BIH18 · Bósnia e Herzegovina · Edin Dzeko'),
('Gold Crumple','BIH19','BIH19 · Bósnia e Herzegovina · Samed Bazdar'),
('Gold Crumple','BIH20','BIH20 · Bósnia e Herzegovina · Haris Tabakovic'),
('Gold Crumple','IRQ1','IRQ1 · Iraque · Escudo'),
('Gold Crumple','IRQ2','IRQ2 · Iraque · Jalal Hassan'),
('Gold Crumple','IRQ3','IRQ3 · Iraque · Rebin Sulaka'),
('Gold Crumple','IRQ4','IRQ4 · Iraque · Hussein Ali'),
('Gold Crumple','IRQ5','IRQ5 · Iraque · Akam Hashem'),
('Gold Crumple','IRQ6','IRQ6 · Iraque · Merchas Doski'),
('Gold Crumple','IRQ7','IRQ7 · Iraque · Zaid Tahseen'),
('Gold Crumple','IRQ8','IRQ8 · Iraque · Manaf Younis'),
('Gold Crumple','IRQ9','IRQ9 · Iraque · Zidane Iqbal'),
('Gold Crumple','IRQ10','IRQ10 · Iraque · Amir Al-Ammari'),
('Gold Crumple','IRQ11','IRQ11 · Iraque · Ibrahim Bavesh'),
('Gold Crumple','IRQ12','IRQ12 · Iraque · Ali Jasim'),
('Gold Crumple','IRQ13','IRQ13 · Iraque · Seleção'),
('Gold Crumple','IRQ14','IRQ14 · Iraque · Youssef Amyn'),
('Gold Crumple','IRQ15','IRQ15 · Iraque · Aimar Sher'),
('Gold Crumple','IRQ16','IRQ16 · Iraque · Marko Farji'),
('Gold Crumple','IRQ17','IRQ17 · Iraque · Osama Rashid'),
('Gold Crumple','IRQ18','IRQ18 · Iraque · Ali Al-Hamadi'),
('Gold Crumple','IRQ19','IRQ19 · Iraque · Aymen Hussein'),
('Gold Crumple','IRQ20','IRQ20 · Iraque · Mohanad Ali'),
('Gold Crumple','TUN1','TUN1 · Tunísia · Escudo'),
('Gold Crumple','TUN2','TUN2 · Tunísia · Bechir Ben Said'),
('Gold Crumple','TUN3','TUN3 · Tunísia · Aymen Dahmen'),
('Gold Crumple','TUN4','TUN4 · Tunísia · Yan Valery'),
('Gold Crumple','TUN5','TUN5 · Tunísia · Montassar Talbi'),
('Gold Crumple','TUN6','TUN6 · Tunísia · Yassine Meriah'),
('Gold Crumple','TUN7','TUN7 · Tunísia · Ali Abdi'),
('Gold Crumple','TUN8','TUN8 · Tunísia · Dylan Bronn'),
('Gold Crumple','TUN9','TUN9 · Tunísia · Ellyes Skhiri'),
('Gold Crumple','TUN10','TUN10 · Tunísia · Aissa Laidouni'),
('Gold Crumple','TUN11','TUN11 · Tunísia · Ferjani Sassi'),
('Gold Crumple','TUN12','TUN12 · Tunísia · Mohamed Ali Ben Romdhane'),
('Gold Crumple','TUN13','TUN13 · Tunísia · Seleção'),
('Gold Crumple','TUN14','TUN14 · Tunísia · Hannibal Mejbri'),
('Gold Crumple','TUN15','TUN15 · Tunísia · Elias Achouri'),
('Gold Crumple','TUN16','TUN16 · Tunísia · Elias Saad'),
('Gold Crumple','TUN17','TUN17 · Tunísia · Hazem Mastouri'),
('Gold Crumple','TUN18','TUN18 · Tunísia · Ismael Gharbi'),
('Gold Crumple','TUN19','TUN19 · Tunísia · Sayfallah Ltaief'),
('Gold Crumple','TUN20','TUN20 · Tunísia · Naim Sliti'),
('Gold Crumple','AUS1','AUS1 · Austrália · Escudo'),
('Gold Crumple','AUS2','AUS2 · Austrália · Mathew Ryan'),
('Gold Crumple','AUS3','AUS3 · Austrália · Joe Gauci'),
('Gold Crumple','AUS4','AUS4 · Austrália · Harry Souttar'),
('Gold Crumple','AUS5','AUS5 · Austrália · Alessandro Circati'),
('Gold Crumple','AUS6','AUS6 · Austrália · Jordan Bos'),
('Gold Crumple','AUS7','AUS7 · Austrália · Aziz Behich'),
('Gold Crumple','AUS8','AUS8 · Austrália · Cameron Burgess'),
('Gold Crumple','AUS9','AUS9 · Austrália · Lewis Miller'),
('Gold Crumple','AUS10','AUS10 · Austrália · Milos Degenek'),
('Gold Crumple','AUS11','AUS11 · Austrália · Jackson Irvine'),
('Gold Crumple','AUS12','AUS12 · Austrália · Riley McGree'),
('Gold Crumple','AUS13','AUS13 · Austrália · Seleção'),
('Gold Crumple','AUS14','AUS14 · Austrália · Aiden O''Neill'),
('Gold Crumple','AUS15','AUS15 · Austrália · Connor Metcalfe'),
('Gold Crumple','AUS16','AUS16 · Austrália · Patrick Yazbek'),
('Gold Crumple','AUS17','AUS17 · Austrália · Craig Goodwin'),
('Gold Crumple','AUS18','AUS18 · Austrália · Kusini Vengi'),
('Gold Crumple','AUS19','AUS19 · Austrália · Nestory Irankunda'),
('Gold Crumple','AUS20','AUS20 · Austrália · Mohamed Touré');

create function public.reserve_new_year_packs() returns trigger
language plpgsql security definer set search_path='' as $$
declare held integer;
begin
 if new.kind <> 'pack' or new.admin_grant_batch is not null or new.grant_logistics_id is not null or new.amount_cents<=0 then
   raise exception 'Esta edição é exclusiva para compra de pacotinhos.';
 end if;
 if tg_op='UPDATE' and new.quantity<>old.quantity then raise exception 'Reserva imutável.'; end if;
 perform pg_advisory_xact_lock(hashtextextended('ocdl:ano-novo:2027',0));
 if new.status in ('cancelled','failed','expired','refunded') then
   -- A paid or revealed item stays out of circulation even on a later reversal.
   if new.paid_at is null and not exists(select 1 from public.envelope_units where order_id=new.id) then
     update public.envelope_new_year_stock set order_id=null,position=null where order_id=new.id;
   end if;
   return new;
 end if;
 select count(*) into held from public.envelope_new_year_stock where order_id=new.id;
 if held=new.quantity then return new; end if;
 if new.status='review' then return new; end if;
 if held<>0 then raise exception 'Reserva incompleta.'; end if;
 -- One random permutation for the entire order, including its reveal order.
 with lottery as materialized (
   select finish,code,gen_random_uuid() ticket from public.envelope_new_year_stock where order_id is null
 ), selected as (
   select finish,code,row_number() over(order by ticket) pos from lottery order by ticket limit new.quantity
 )
 update public.envelope_new_year_stock s set order_id=new.id,position=x.pos
 from selected x where s.finish=x.finish and s.code=x.code and s.order_id is null;
 get diagnostics held=row_count;
 if held<>new.quantity then raise exception 'Estoque insuficiente para Ano Novo. Atualize os pacotinhos.' using errcode='P2027'; end if;
 return new;
end $$;
revoke all on function public.reserve_new_year_packs() from public,anon,authenticated;
create trigger reserve_new_year after insert or update of status,quantity on public.envelope_orders
 for each row when (new.catalog_id='ano-novo') execute function public.reserve_new_year_packs();

-- Preserve existing ownership, payment, idempotency, logistics and other edition rules.
do $install$
declare fn text:=pg_get_functiondef('public.open_envelope_unit(uuid,uuid,integer,integer)'::regprocedure);
 start_draw text:='for idx in 0..3 loop';
 end_draw text:=$marker$reward_player:=players->>(floor(p_player_roll::numeric*jsonb_array_length(players)/1000000)::int);$marker$;
begin
 if strpos(fn,start_draw)=0 or strpos(fn,end_draw)=0 or strpos(fn,start_draw)<strpos(fn,'if u.opened_at is not null') then
   raise exception 'Revise a função de abertura antes da instalação.';
 end if;
 fn:=replace(fn,start_draw,$draw$if o.catalog_id='ano-novo' then
   select title,finish into strict reward_player,reward_rarity from public.envelope_new_year_stock
    where order_id=o.id and position=u.sequence;
 else
   for idx in 0..3 loop$draw$);
 execute replace(fn,end_draw,end_draw||' end if;');
end $install$;

-- Inactive until owner confirms price and availability. Legacy chance slots are unused.
insert into public.envelope_catalog(id,name,price_cents,image,card_back_image,players,chances,active,pilot_only)
select 'ano-novo','Ano Novo das Legends',3500,'/envelopes/envelope-ano-novo-2027.png',
 '/envelopes/card-back-ano-novo-2027.png',
 '["Prizm","Gold Crumple"]','[50,50,0,0]',false,false
;

-- Price before freight reconciliation and the existing Club discount.
create function public.price_new_year_packs() returns trigger
language plpgsql set search_path='' as $$
begin
 if (new.snapshot->>'price_cents')::int is distinct from 3500 then
   raise exception 'Preço de Ano Novo inválido.';
 end if;
 new.amount_cents := (new.quantity / 4)*12000 + (new.quantity % 4)*3500 + coalesce(new.freight_cents,0);
 return new;
end $$;
create trigger price_new_year before insert on public.envelope_orders for each row
 when (new.catalog_id='ano-novo') execute function public.price_new_year_packs();

revoke all on function public.price_new_year_packs() from public,anon,authenticated;
