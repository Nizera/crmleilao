// Local copy of the edition manifest. No payment, allocation or customer data.
const cards = [
  {
    "player": "PAR1 · Paraguai · Escudo",
    "rarity": "Prizm"
  },
  {
    "player": "PAR2 · Paraguai · Roberto Fernandez",
    "rarity": "Prizm"
  },
  {
    "player": "PAR3 · Paraguai · Orlando Gill",
    "rarity": "Prizm"
  },
  {
    "player": "PAR4 · Paraguai · Gustavo Gomez",
    "rarity": "Prizm"
  },
  {
    "player": "PAR5 · Paraguai · Fabián Balbuena",
    "rarity": "Prizm"
  },
  {
    "player": "PAR6 · Paraguai · Juan José Cáceres",
    "rarity": "Prizm"
  },
  {
    "player": "PAR7 · Paraguai · Omar Alderete",
    "rarity": "Prizm"
  },
  {
    "player": "PAR8 · Paraguai · Junior Alonso",
    "rarity": "Prizm"
  },
  {
    "player": "PAR9 · Paraguai · Mathías Villasanti",
    "rarity": "Prizm"
  },
  {
    "player": "PAR10 · Paraguai · Diego Gomez",
    "rarity": "Prizm"
  },
  {
    "player": "PAR11 · Paraguai · Damián Bobadilla",
    "rarity": "Prizm"
  },
  {
    "player": "PAR12 · Paraguai · Andres Cubas",
    "rarity": "Prizm"
  },
  {
    "player": "PAR13 · Paraguai · Seleção",
    "rarity": "Prizm"
  },
  {
    "player": "PAR14 · Paraguai · Matias Galarza Fonda",
    "rarity": "Prizm"
  },
  {
    "player": "PAR15 · Paraguai · Julio Enciso",
    "rarity": "Prizm"
  },
  {
    "player": "PAR16 · Paraguai · Alejandro Romero Gamarra",
    "rarity": "Prizm"
  },
  {
    "player": "PAR17 · Paraguai · Miguel Almirón",
    "rarity": "Prizm"
  },
  {
    "player": "PAR18 · Paraguai · Ramon Sosa",
    "rarity": "Prizm"
  },
  {
    "player": "PAR19 · Paraguai · Angel Romero",
    "rarity": "Prizm"
  },
  {
    "player": "PAR20 · Paraguai · Antonio Sanabria",
    "rarity": "Prizm"
  },
  {
    "player": "TUR1 · Turquia · Escudo",
    "rarity": "Prizm"
  },
  {
    "player": "TUR2 · Turquia · Ugurcan Cakir",
    "rarity": "Prizm"
  },
  {
    "player": "TUR3 · Turquia · Mert Muldur",
    "rarity": "Prizm"
  },
  {
    "player": "TUR4 · Turquia · Zeki Celik",
    "rarity": "Prizm"
  },
  {
    "player": "TUR5 · Turquia · Abdulkerim Bardakci",
    "rarity": "Prizm"
  },
  {
    "player": "TUR6 · Turquia · Caglar Soyuncu",
    "rarity": "Prizm"
  },
  {
    "player": "TUR7 · Turquia · Merih Demiral",
    "rarity": "Prizm"
  },
  {
    "player": "TUR8 · Turquia · Ferdi Kadioglu",
    "rarity": "Prizm"
  },
  {
    "player": "TUR9 · Turquia · Kaan Ayhan",
    "rarity": "Prizm"
  },
  {
    "player": "TUR10 · Turquia · Ismail Yuksek",
    "rarity": "Prizm"
  },
  {
    "player": "TUR11 · Turquia · Hakan Calhanoglu",
    "rarity": "Prizm"
  },
  {
    "player": "TUR12 · Turquia · Orkun Kokcu",
    "rarity": "Prizm"
  },
  {
    "player": "TUR13 · Turquia · Seleção",
    "rarity": "Prizm"
  },
  {
    "player": "TUR14 · Turquia · Arda Guler",
    "rarity": "Prizm"
  },
  {
    "player": "TUR15 · Turquia · Irfan Can Kahveci",
    "rarity": "Prizm"
  },
  {
    "player": "TUR16 · Turquia · Yunus Akgun",
    "rarity": "Prizm"
  },
  {
    "player": "TUR17 · Turquia · Can Uzun",
    "rarity": "Prizm"
  },
  {
    "player": "TUR18 · Turquia · Baris Alper Yilmaz",
    "rarity": "Prizm"
  },
  {
    "player": "TUR19 · Turquia · Kerem Akturkoglu",
    "rarity": "Prizm"
  },
  {
    "player": "TUR20 · Turquia · Kenan Yildiz",
    "rarity": "Prizm"
  },
  {
    "player": "ECU1 · Equador · Escudo",
    "rarity": "Prizm"
  },
  {
    "player": "ECU2 · Equador · Hernán Galíndez",
    "rarity": "Prizm"
  },
  {
    "player": "ECU3 · Equador · Gonzalo Valle",
    "rarity": "Prizm"
  },
  {
    "player": "ECU4 · Equador · Piero Hincapié",
    "rarity": "Prizm"
  },
  {
    "player": "ECU5 · Equador · Pervis Estupiñán",
    "rarity": "Prizm"
  },
  {
    "player": "ECU6 · Equador · Willian Pacho",
    "rarity": "Prizm"
  },
  {
    "player": "ECU7 · Equador · Ángelo Preciado",
    "rarity": "Prizm"
  },
  {
    "player": "ECU8 · Equador · Joel Ordóñez",
    "rarity": "Prizm"
  },
  {
    "player": "ECU9 · Equador · Moises Caicedo",
    "rarity": "Prizm"
  },
  {
    "player": "ECU10 · Equador · Alan Franco",
    "rarity": "Prizm"
  },
  {
    "player": "ECU11 · Equador · Kendry Paez",
    "rarity": "Prizm"
  },
  {
    "player": "ECU12 · Equador · Pedro Vite",
    "rarity": "Prizm"
  },
  {
    "player": "ECU13 · Equador · Seleção",
    "rarity": "Prizm"
  },
  {
    "player": "ECU14 · Equador · John Veboah",
    "rarity": "Prizm"
  },
  {
    "player": "ECU15 · Equador · Leonardo Campana",
    "rarity": "Prizm"
  },
  {
    "player": "ECU16 · Equador · Gonzalo Plata",
    "rarity": "Prizm"
  },
  {
    "player": "ECU17 · Equador · Nilson Angulo",
    "rarity": "Prizm"
  },
  {
    "player": "ECU18 · Equador · Alan Minda",
    "rarity": "Prizm"
  },
  {
    "player": "ECU19 · Equador · Kevin Rodriguez",
    "rarity": "Prizm"
  },
  {
    "player": "ECU20 · Equador · Enner Valencia",
    "rarity": "Prizm"
  },
  {
    "player": "MEX1 · México · Escudo",
    "rarity": "Prizm"
  },
  {
    "player": "MEX2 · México · Luis Malagón",
    "rarity": "Prizm"
  },
  {
    "player": "MEX3 · México · Johan Vasquez",
    "rarity": "Prizm"
  },
  {
    "player": "MEX4 · México · Jorge Sánchez",
    "rarity": "Prizm"
  },
  {
    "player": "MEX5 · México · Cesar Montes",
    "rarity": "Prizm"
  },
  {
    "player": "MEX6 · México · Jesus Gallardo",
    "rarity": "Prizm"
  },
  {
    "player": "MEX7 · México · Israel Reyes",
    "rarity": "Prizm"
  },
  {
    "player": "MEX8 · México · Diego Lainez",
    "rarity": "Prizm"
  },
  {
    "player": "MEX9 · México · Carlos Rodriguez",
    "rarity": "Prizm"
  },
  {
    "player": "MEX10 · México · Edson Alvarez",
    "rarity": "Prizm"
  },
  {
    "player": "MEX11 · México · Orbelin Pineda",
    "rarity": "Prizm"
  },
  {
    "player": "MEX12 · México · Marcel Ruiz",
    "rarity": "Prizm"
  },
  {
    "player": "MEX13 · México · Seleção",
    "rarity": "Prizm"
  },
  {
    "player": "MEX14 · México · Érick Sánchez",
    "rarity": "Prizm"
  },
  {
    "player": "MEX15 · México · Hirving Lozano",
    "rarity": "Prizm"
  },
  {
    "player": "MEX16 · México · Santiago Giménez",
    "rarity": "Prizm"
  },
  {
    "player": "MEX17 · México · Raúl Jiménez",
    "rarity": "Prizm"
  },
  {
    "player": "MEX18 · México · Alexis Vega",
    "rarity": "Prizm"
  },
  {
    "player": "MEX19 · México · Roberto Alvarado",
    "rarity": "Prizm"
  },
  {
    "player": "MEX20 · México · Cesar Huerta",
    "rarity": "Prizm"
  },
  {
    "player": "BIH1 · Bósnia e Herzegovina · Escudo",
    "rarity": "Prizm"
  },
  {
    "player": "BIH2 · Bósnia e Herzegovina · Nikola Vasilj",
    "rarity": "Prizm"
  },
  {
    "player": "BIH3 · Bósnia e Herzegovina · Amer Dedic",
    "rarity": "Prizm"
  },
  {
    "player": "BIH4 · Bósnia e Herzegovina · Sead Kolasinac",
    "rarity": "Prizm"
  },
  {
    "player": "BIH5 · Bósnia e Herzegovina · Tarik Muharemovic",
    "rarity": "Prizm"
  },
  {
    "player": "BIH6 · Bósnia e Herzegovina · Nihad Mujakic",
    "rarity": "Prizm"
  },
  {
    "player": "BIH7 · Bósnia e Herzegovina · Nikola Katic",
    "rarity": "Prizm"
  },
  {
    "player": "BIH8 · Bósnia e Herzegovina · Amir Hadziahmetovic",
    "rarity": "Prizm"
  },
  {
    "player": "BIH9 · Bósnia e Herzegovina · Benjamin Tahirovic",
    "rarity": "Prizm"
  },
  {
    "player": "BIH10 · Bósnia e Herzegovina · Armin Gigovic",
    "rarity": "Prizm"
  },
  {
    "player": "BIH11 · Bósnia e Herzegovina · Ivan Sunjic",
    "rarity": "Prizm"
  },
  {
    "player": "BIH12 · Bósnia e Herzegovina · Ivan Basic",
    "rarity": "Prizm"
  },
  {
    "player": "BIH13 · Bósnia e Herzegovina · Seleção",
    "rarity": "Prizm"
  },
  {
    "player": "BIH14 · Bósnia e Herzegovina · Dzenis Burnic",
    "rarity": "Prizm"
  },
  {
    "player": "BIH15 · Bósnia e Herzegovina · Esmir Bajraktarevic",
    "rarity": "Prizm"
  },
  {
    "player": "BIH16 · Bósnia e Herzegovina · Amar Memic",
    "rarity": "Prizm"
  },
  {
    "player": "BIH17 · Bósnia e Herzegovina · Ermedin Demirovic",
    "rarity": "Prizm"
  },
  {
    "player": "BIH18 · Bósnia e Herzegovina · Edin Dzeko",
    "rarity": "Prizm"
  },
  {
    "player": "BIH19 · Bósnia e Herzegovina · Samed Bazdar",
    "rarity": "Prizm"
  },
  {
    "player": "BIH20 · Bósnia e Herzegovina · Haris Tabakovic",
    "rarity": "Prizm"
  },
  {
    "player": "SCO1 · Escócia · Escudo",
    "rarity": "Prizm"
  },
  {
    "player": "SCO2 · Escócia · Angus Gunn",
    "rarity": "Prizm"
  },
  {
    "player": "SCO3 · Escócia · Jack Hendry",
    "rarity": "Prizm"
  },
  {
    "player": "SCO4 · Escócia · Kieran Tierney",
    "rarity": "Prizm"
  },
  {
    "player": "SCO5 · Escócia · Aaron Hickey",
    "rarity": "Prizm"
  },
  {
    "player": "SCO6 · Escócia · Andrew Robertson",
    "rarity": "Prizm"
  },
  {
    "player": "SCO7 · Escócia · Scott McKenna",
    "rarity": "Prizm"
  },
  {
    "player": "SCO8 · Escócia · John Souttar",
    "rarity": "Prizm"
  },
  {
    "player": "SCO9 · Escócia · Anthony Ralston",
    "rarity": "Prizm"
  },
  {
    "player": "SCO10 · Escócia · Grant Hanley",
    "rarity": "Prizm"
  },
  {
    "player": "SCO11 · Escócia · Scott McTominay",
    "rarity": "Prizm"
  },
  {
    "player": "SCO12 · Escócia · Billy Gilmour",
    "rarity": "Prizm"
  },
  {
    "player": "SCO13 · Escócia · Seleção",
    "rarity": "Prizm"
  },
  {
    "player": "SCO14 · Escócia · Lewis Ferguson",
    "rarity": "Prizm"
  },
  {
    "player": "SCO15 · Escócia · Ryan Christie",
    "rarity": "Prizm"
  },
  {
    "player": "SCO16 · Escócia · Kenny McLean",
    "rarity": "Prizm"
  },
  {
    "player": "SCO17 · Escócia · John McGinn",
    "rarity": "Prizm"
  },
  {
    "player": "SCO18 · Escócia · Lyndon Dykes",
    "rarity": "Prizm"
  },
  {
    "player": "SCO19 · Escócia · Che Adams",
    "rarity": "Prizm"
  },
  {
    "player": "SCO20 · Escócia · Ben Gannon-Doak",
    "rarity": "Prizm"
  },
  {
    "player": "CZE1 · República Tcheca · Escudo",
    "rarity": "Prizm"
  },
  {
    "player": "CZE2 · República Tcheca · Matej Kovar",
    "rarity": "Prizm"
  },
  {
    "player": "CZE3 · República Tcheca · Jindrich Stanek",
    "rarity": "Prizm"
  },
  {
    "player": "CZE4 · República Tcheca · Ladislav Krejci",
    "rarity": "Prizm"
  },
  {
    "player": "CZE5 · República Tcheca · Vladimir Coufal",
    "rarity": "Prizm"
  },
  {
    "player": "CZE6 · República Tcheca · Jaroslav Zeleny",
    "rarity": "Prizm"
  },
  {
    "player": "CZE7 · República Tcheca · Tomas Holes",
    "rarity": "Prizm"
  },
  {
    "player": "CZE8 · República Tcheca · David Zima",
    "rarity": "Prizm"
  },
  {
    "player": "CZE9 · República Tcheca · Michal Sadilek",
    "rarity": "Prizm"
  },
  {
    "player": "CZE10 · República Tcheca · Lukas Provod",
    "rarity": "Prizm"
  },
  {
    "player": "CZE11 · República Tcheca · Lukas Cerv",
    "rarity": "Prizm"
  },
  {
    "player": "CZE12 · República Tcheca · Tomas Soucek",
    "rarity": "Prizm"
  },
  {
    "player": "CZE13 · República Tcheca · Seleção",
    "rarity": "Prizm"
  },
  {
    "player": "CZE14 · República Tcheca · Pavel Sulc",
    "rarity": "Prizm"
  },
  {
    "player": "CZE15 · República Tcheca · Matej Vydra",
    "rarity": "Prizm"
  },
  {
    "player": "CZE16 · República Tcheca · Vasil Kusej",
    "rarity": "Prizm"
  },
  {
    "player": "CZE17 · República Tcheca · Tomas Chory",
    "rarity": "Prizm"
  },
  {
    "player": "CZE18 · República Tcheca · Vaclav Cerny",
    "rarity": "Prizm"
  },
  {
    "player": "CZE19 · República Tcheca · Adam Hlozek",
    "rarity": "Prizm"
  },
  {
    "player": "CZE20 · República Tcheca · Patrik Schick",
    "rarity": "Prizm"
  },
  {
    "player": "TUN1 · Tunísia · Escudo",
    "rarity": "Prizm"
  },
  {
    "player": "TUN2 · Tunísia · Bechir Ben Said",
    "rarity": "Prizm"
  },
  {
    "player": "TUN3 · Tunísia · Aymen Dahmen",
    "rarity": "Prizm"
  },
  {
    "player": "TUN4 · Tunísia · Yan Valery",
    "rarity": "Prizm"
  },
  {
    "player": "TUN5 · Tunísia · Montassar Talbi",
    "rarity": "Prizm"
  },
  {
    "player": "TUN6 · Tunísia · Yassine Meriah",
    "rarity": "Prizm"
  },
  {
    "player": "TUN7 · Tunísia · Ali Abdi",
    "rarity": "Prizm"
  },
  {
    "player": "TUN8 · Tunísia · Dylan Bronn",
    "rarity": "Prizm"
  },
  {
    "player": "TUN9 · Tunísia · Ellyes Skhiri",
    "rarity": "Prizm"
  },
  {
    "player": "TUN10 · Tunísia · Aissa Laidouni",
    "rarity": "Prizm"
  },
  {
    "player": "TUN11 · Tunísia · Ferjani Sassi",
    "rarity": "Prizm"
  },
  {
    "player": "TUN12 · Tunísia · Mohamed Ali Ben Romdhane",
    "rarity": "Prizm"
  },
  {
    "player": "TUN13 · Tunísia · Seleção",
    "rarity": "Prizm"
  },
  {
    "player": "TUN14 · Tunísia · Hannibal Mejbri",
    "rarity": "Prizm"
  },
  {
    "player": "TUN15 · Tunísia · Elias Achouri",
    "rarity": "Prizm"
  },
  {
    "player": "TUN16 · Tunísia · Elias Saad",
    "rarity": "Prizm"
  },
  {
    "player": "TUN17 · Tunísia · Hazem Mastouri",
    "rarity": "Prizm"
  },
  {
    "player": "TUN18 · Tunísia · Ismael Gharbi",
    "rarity": "Prizm"
  },
  {
    "player": "TUN19 · Tunísia · Sayfallah Ltaief",
    "rarity": "Prizm"
  },
  {
    "player": "TUN20 · Tunísia · Naim Sliti",
    "rarity": "Prizm"
  },
  {
    "player": "JPN1 · Japão · Escudo",
    "rarity": "Gold Crumple"
  },
  {
    "player": "JPN2 · Japão · Zion Suzuki",
    "rarity": "Gold Crumple"
  },
  {
    "player": "JPN3 · Japão · Henry Heroki Mochizuki",
    "rarity": "Gold Crumple"
  },
  {
    "player": "JPN4 · Japão · Ayumu Seko",
    "rarity": "Gold Crumple"
  },
  {
    "player": "JPN5 · Japão · Junnosuke Suzuki",
    "rarity": "Gold Crumple"
  },
  {
    "player": "JPN6 · Japão · Shogo Taniguchi",
    "rarity": "Gold Crumple"
  },
  {
    "player": "JPN7 · Japão · Tsuyoshi Watanabe",
    "rarity": "Gold Crumple"
  },
  {
    "player": "JPN8 · Japão · Kaishu Sano",
    "rarity": "Gold Crumple"
  },
  {
    "player": "JPN9 · Japão · Yuki Soma",
    "rarity": "Gold Crumple"
  },
  {
    "player": "JPN10 · Japão · Ao Tanaka",
    "rarity": "Gold Crumple"
  },
  {
    "player": "JPN11 · Japão · Daichi Kamada",
    "rarity": "Gold Crumple"
  },
  {
    "player": "JPN12 · Japão · Takefusa Kubo",
    "rarity": "Gold Crumple"
  },
  {
    "player": "JPN13 · Japão · Seleção",
    "rarity": "Gold Crumple"
  },
  {
    "player": "JPN14 · Japão · Ritsu Doan",
    "rarity": "Gold Crumple"
  },
  {
    "player": "JPN15 · Japão · Keito Nakamura",
    "rarity": "Gold Crumple"
  },
  {
    "player": "JPN16 · Japão · Takumi Minamino",
    "rarity": "Gold Crumple"
  },
  {
    "player": "JPN17 · Japão · Shuto Machino",
    "rarity": "Gold Crumple"
  },
  {
    "player": "JPN18 · Japão · Junya Ito",
    "rarity": "Gold Crumple"
  },
  {
    "player": "JPN19 · Japão · Koki Ogawa",
    "rarity": "Gold Crumple"
  },
  {
    "player": "JPN20 · Japão · Ayase Ueda",
    "rarity": "Gold Crumple"
  },
  {
    "player": "SWE1 · Suécia · Escudo",
    "rarity": "Gold Crumple"
  },
  {
    "player": "SWE2 · Suécia · Victor Johansson",
    "rarity": "Gold Crumple"
  },
  {
    "player": "SWE3 · Suécia · Isak Hien",
    "rarity": "Gold Crumple"
  },
  {
    "player": "SWE4 · Suécia · Gabriel Gudmundsson",
    "rarity": "Gold Crumple"
  },
  {
    "player": "SWE5 · Suécia · Emil Holm",
    "rarity": "Gold Crumple"
  },
  {
    "player": "SWE6 · Suécia · Victor Nilsson Lindelöf",
    "rarity": "Gold Crumple"
  },
  {
    "player": "SWE7 · Suécia · Gustaf Lagerbielke",
    "rarity": "Gold Crumple"
  },
  {
    "player": "SWE8 · Suécia · Lucas Bergvall",
    "rarity": "Gold Crumple"
  },
  {
    "player": "SWE9 · Suécia · Hugo Larsson",
    "rarity": "Gold Crumple"
  },
  {
    "player": "SWE10 · Suécia · Jesper Karlström",
    "rarity": "Gold Crumple"
  },
  {
    "player": "SWE11 · Suécia · Yasin Ayari",
    "rarity": "Gold Crumple"
  },
  {
    "player": "SWE12 · Suécia · Mattias Svanberg",
    "rarity": "Gold Crumple"
  },
  {
    "player": "SWE13 · Suécia · Seleção",
    "rarity": "Gold Crumple"
  },
  {
    "player": "SWE14 · Suécia · Daniel Svensson",
    "rarity": "Gold Crumple"
  },
  {
    "player": "SWE15 · Suécia · Ken Sema",
    "rarity": "Gold Crumple"
  },
  {
    "player": "SWE16 · Suécia · Roony Bardghji",
    "rarity": "Gold Crumple"
  },
  {
    "player": "SWE17 · Suécia · Dejan Kulusevski",
    "rarity": "Gold Crumple"
  },
  {
    "player": "SWE18 · Suécia · Anthony Elanga",
    "rarity": "Gold Crumple"
  },
  {
    "player": "SWE19 · Suécia · Alexander Isak",
    "rarity": "Gold Crumple"
  },
  {
    "player": "SWE20 · Suécia · Viktor Gyökeres",
    "rarity": "Gold Crumple"
  },
  {
    "player": "COD1 · RD Congo · Escudo",
    "rarity": "Gold Crumple"
  },
  {
    "player": "COD2 · RD Congo · Lionel Mpasi",
    "rarity": "Gold Crumple"
  },
  {
    "player": "COD3 · RD Congo · Aaron Wan-Bissaka",
    "rarity": "Gold Crumple"
  },
  {
    "player": "COD4 · RD Congo · Axel Tuanzebe",
    "rarity": "Gold Crumple"
  },
  {
    "player": "COD5 · RD Congo · Arthur Masuaku",
    "rarity": "Gold Crumple"
  },
  {
    "player": "COD6 · RD Congo · Chancel Mbemba",
    "rarity": "Gold Crumple"
  },
  {
    "player": "COD7 · RD Congo · Joris Kayembe",
    "rarity": "Gold Crumple"
  },
  {
    "player": "COD8 · RD Congo · Charles Pickel",
    "rarity": "Gold Crumple"
  },
  {
    "player": "COD9 · RD Congo · Ngal'ayel Mukau",
    "rarity": "Gold Crumple"
  },
  {
    "player": "COD10 · RD Congo · Edo Kayembe",
    "rarity": "Gold Crumple"
  },
  {
    "player": "COD11 · RD Congo · Samuel Moutoussamy",
    "rarity": "Gold Crumple"
  },
  {
    "player": "COD12 · RD Congo · Noah Sadiki",
    "rarity": "Gold Crumple"
  },
  {
    "player": "COD13 · RD Congo · Seleção",
    "rarity": "Gold Crumple"
  },
  {
    "player": "COD14 · RD Congo · Théo Bongonda",
    "rarity": "Gold Crumple"
  },
  {
    "player": "COD15 · RD Congo · Meschak Elia",
    "rarity": "Gold Crumple"
  },
  {
    "player": "COD16 · RD Congo · Yoane Wissa",
    "rarity": "Gold Crumple"
  },
  {
    "player": "COD17 · RD Congo · Brian Cipenga",
    "rarity": "Gold Crumple"
  },
  {
    "player": "COD18 · RD Congo · Fiston Mayele",
    "rarity": "Gold Crumple"
  },
  {
    "player": "COD19 · RD Congo · Cédric Bakambu",
    "rarity": "Gold Crumple"
  },
  {
    "player": "COD20 · RD Congo · Nathanaël Mbuku",
    "rarity": "Gold Crumple"
  },
  {
    "player": "ALG1 · Argélia · Escudo",
    "rarity": "Gold Crumple"
  },
  {
    "player": "ALG2 · Argélia · Alexis Guendouz",
    "rarity": "Gold Crumple"
  },
  {
    "player": "ALG3 · Argélia · Ramy Bensebaini",
    "rarity": "Gold Crumple"
  },
  {
    "player": "ALG4 · Argélia · Youcef Atal",
    "rarity": "Gold Crumple"
  },
  {
    "player": "ALG5 · Argélia · Rayan Aït-Nouri",
    "rarity": "Gold Crumple"
  },
  {
    "player": "ALG6 · Argélia · Mohamed Amine Tougai",
    "rarity": "Gold Crumple"
  },
  {
    "player": "ALG7 · Argélia · Aïssa Mandi",
    "rarity": "Gold Crumple"
  },
  {
    "player": "ALG8 · Argélia · Ismael Bennacer",
    "rarity": "Gold Crumple"
  },
  {
    "player": "ALG9 · Argélia · Houssem Aquar",
    "rarity": "Gold Crumple"
  },
  {
    "player": "ALG10 · Argélia · Hicham Boudaoui",
    "rarity": "Gold Crumple"
  },
  {
    "player": "ALG11 · Argélia · Ramiz Zerrouki",
    "rarity": "Gold Crumple"
  },
  {
    "player": "ALG12 · Argélia · Nabil Bentalab",
    "rarity": "Gold Crumple"
  },
  {
    "player": "ALG13 · Argélia · Seleção",
    "rarity": "Gold Crumple"
  },
  {
    "player": "ALG14 · Argélia · Farés Chaibi",
    "rarity": "Gold Crumple"
  },
  {
    "player": "ALG15 · Argélia · Riyad Mahrez",
    "rarity": "Gold Crumple"
  },
  {
    "player": "ALG16 · Argélia · Said Benrahma",
    "rarity": "Gold Crumple"
  },
  {
    "player": "ALG17 · Argélia · Anis Hadj Moussa",
    "rarity": "Gold Crumple"
  },
  {
    "player": "ALG18 · Argélia · Amine Gouiri",
    "rarity": "Gold Crumple"
  },
  {
    "player": "ALG19 · Argélia · Baghdad Bounedjah",
    "rarity": "Gold Crumple"
  },
  {
    "player": "ALG20 · Argélia · Mohammed Amoura",
    "rarity": "Gold Crumple"
  },
  {
    "player": "BIH1 · Bósnia e Herzegovina · Escudo",
    "rarity": "Gold Crumple"
  },
  {
    "player": "BIH2 · Bósnia e Herzegovina · Nikola Vasilj",
    "rarity": "Gold Crumple"
  },
  {
    "player": "BIH3 · Bósnia e Herzegovina · Amer Dedic",
    "rarity": "Gold Crumple"
  },
  {
    "player": "BIH4 · Bósnia e Herzegovina · Sead Kolasinac",
    "rarity": "Gold Crumple"
  },
  {
    "player": "BIH5 · Bósnia e Herzegovina · Tarik Muharemovic",
    "rarity": "Gold Crumple"
  },
  {
    "player": "BIH6 · Bósnia e Herzegovina · Nihad Mujakic",
    "rarity": "Gold Crumple"
  },
  {
    "player": "BIH7 · Bósnia e Herzegovina · Nikola Katic",
    "rarity": "Gold Crumple"
  },
  {
    "player": "BIH8 · Bósnia e Herzegovina · Amir Hadziahmetovic",
    "rarity": "Gold Crumple"
  },
  {
    "player": "BIH9 · Bósnia e Herzegovina · Benjamin Tahirovic",
    "rarity": "Gold Crumple"
  },
  {
    "player": "BIH10 · Bósnia e Herzegovina · Armin Gigovic",
    "rarity": "Gold Crumple"
  },
  {
    "player": "BIH11 · Bósnia e Herzegovina · Ivan Sunjic",
    "rarity": "Gold Crumple"
  },
  {
    "player": "BIH12 · Bósnia e Herzegovina · Ivan Basic",
    "rarity": "Gold Crumple"
  },
  {
    "player": "BIH13 · Bósnia e Herzegovina · Seleção",
    "rarity": "Gold Crumple"
  },
  {
    "player": "BIH14 · Bósnia e Herzegovina · Dzenis Burnic",
    "rarity": "Gold Crumple"
  },
  {
    "player": "BIH15 · Bósnia e Herzegovina · Esmir Bajraktarevic",
    "rarity": "Gold Crumple"
  },
  {
    "player": "BIH16 · Bósnia e Herzegovina · Amar Memic",
    "rarity": "Gold Crumple"
  },
  {
    "player": "BIH17 · Bósnia e Herzegovina · Ermedin Demirovic",
    "rarity": "Gold Crumple"
  },
  {
    "player": "BIH18 · Bósnia e Herzegovina · Edin Dzeko",
    "rarity": "Gold Crumple"
  },
  {
    "player": "BIH19 · Bósnia e Herzegovina · Samed Bazdar",
    "rarity": "Gold Crumple"
  },
  {
    "player": "BIH20 · Bósnia e Herzegovina · Haris Tabakovic",
    "rarity": "Gold Crumple"
  },
  {
    "player": "IRQ1 · Iraque · Escudo",
    "rarity": "Gold Crumple"
  },
  {
    "player": "IRQ2 · Iraque · Jalal Hassan",
    "rarity": "Gold Crumple"
  },
  {
    "player": "IRQ3 · Iraque · Rebin Sulaka",
    "rarity": "Gold Crumple"
  },
  {
    "player": "IRQ4 · Iraque · Hussein Ali",
    "rarity": "Gold Crumple"
  },
  {
    "player": "IRQ5 · Iraque · Akam Hashem",
    "rarity": "Gold Crumple"
  },
  {
    "player": "IRQ6 · Iraque · Merchas Doski",
    "rarity": "Gold Crumple"
  },
  {
    "player": "IRQ7 · Iraque · Zaid Tahseen",
    "rarity": "Gold Crumple"
  },
  {
    "player": "IRQ8 · Iraque · Manaf Younis",
    "rarity": "Gold Crumple"
  },
  {
    "player": "IRQ9 · Iraque · Zidane Iqbal",
    "rarity": "Gold Crumple"
  },
  {
    "player": "IRQ10 · Iraque · Amir Al-Ammari",
    "rarity": "Gold Crumple"
  },
  {
    "player": "IRQ11 · Iraque · Ibrahim Bavesh",
    "rarity": "Gold Crumple"
  },
  {
    "player": "IRQ12 · Iraque · Ali Jasim",
    "rarity": "Gold Crumple"
  },
  {
    "player": "IRQ13 · Iraque · Seleção",
    "rarity": "Gold Crumple"
  },
  {
    "player": "IRQ14 · Iraque · Youssef Amyn",
    "rarity": "Gold Crumple"
  },
  {
    "player": "IRQ15 · Iraque · Aimar Sher",
    "rarity": "Gold Crumple"
  },
  {
    "player": "IRQ16 · Iraque · Marko Farji",
    "rarity": "Gold Crumple"
  },
  {
    "player": "IRQ17 · Iraque · Osama Rashid",
    "rarity": "Gold Crumple"
  },
  {
    "player": "IRQ18 · Iraque · Ali Al-Hamadi",
    "rarity": "Gold Crumple"
  },
  {
    "player": "IRQ19 · Iraque · Aymen Hussein",
    "rarity": "Gold Crumple"
  },
  {
    "player": "IRQ20 · Iraque · Mohanad Ali",
    "rarity": "Gold Crumple"
  },
  {
    "player": "TUN1 · Tunísia · Escudo",
    "rarity": "Gold Crumple"
  },
  {
    "player": "TUN2 · Tunísia · Bechir Ben Said",
    "rarity": "Gold Crumple"
  },
  {
    "player": "TUN3 · Tunísia · Aymen Dahmen",
    "rarity": "Gold Crumple"
  },
  {
    "player": "TUN4 · Tunísia · Yan Valery",
    "rarity": "Gold Crumple"
  },
  {
    "player": "TUN5 · Tunísia · Montassar Talbi",
    "rarity": "Gold Crumple"
  },
  {
    "player": "TUN6 · Tunísia · Yassine Meriah",
    "rarity": "Gold Crumple"
  },
  {
    "player": "TUN7 · Tunísia · Ali Abdi",
    "rarity": "Gold Crumple"
  },
  {
    "player": "TUN8 · Tunísia · Dylan Bronn",
    "rarity": "Gold Crumple"
  },
  {
    "player": "TUN9 · Tunísia · Ellyes Skhiri",
    "rarity": "Gold Crumple"
  },
  {
    "player": "TUN10 · Tunísia · Aissa Laidouni",
    "rarity": "Gold Crumple"
  },
  {
    "player": "TUN11 · Tunísia · Ferjani Sassi",
    "rarity": "Gold Crumple"
  },
  {
    "player": "TUN12 · Tunísia · Mohamed Ali Ben Romdhane",
    "rarity": "Gold Crumple"
  },
  {
    "player": "TUN13 · Tunísia · Seleção",
    "rarity": "Gold Crumple"
  },
  {
    "player": "TUN14 · Tunísia · Hannibal Mejbri",
    "rarity": "Gold Crumple"
  },
  {
    "player": "TUN15 · Tunísia · Elias Achouri",
    "rarity": "Gold Crumple"
  },
  {
    "player": "TUN16 · Tunísia · Elias Saad",
    "rarity": "Gold Crumple"
  },
  {
    "player": "TUN17 · Tunísia · Hazem Mastouri",
    "rarity": "Gold Crumple"
  },
  {
    "player": "TUN18 · Tunísia · Ismael Gharbi",
    "rarity": "Gold Crumple"
  },
  {
    "player": "TUN19 · Tunísia · Sayfallah Ltaief",
    "rarity": "Gold Crumple"
  },
  {
    "player": "TUN20 · Tunísia · Naim Sliti",
    "rarity": "Gold Crumple"
  },
  {
    "player": "AUS1 · Austrália · Escudo",
    "rarity": "Gold Crumple"
  },
  {
    "player": "AUS2 · Austrália · Mathew Ryan",
    "rarity": "Gold Crumple"
  },
  {
    "player": "AUS3 · Austrália · Joe Gauci",
    "rarity": "Gold Crumple"
  },
  {
    "player": "AUS4 · Austrália · Harry Souttar",
    "rarity": "Gold Crumple"
  },
  {
    "player": "AUS5 · Austrália · Alessandro Circati",
    "rarity": "Gold Crumple"
  },
  {
    "player": "AUS6 · Austrália · Jordan Bos",
    "rarity": "Gold Crumple"
  },
  {
    "player": "AUS7 · Austrália · Aziz Behich",
    "rarity": "Gold Crumple"
  },
  {
    "player": "AUS8 · Austrália · Cameron Burgess",
    "rarity": "Gold Crumple"
  },
  {
    "player": "AUS9 · Austrália · Lewis Miller",
    "rarity": "Gold Crumple"
  },
  {
    "player": "AUS10 · Austrália · Milos Degenek",
    "rarity": "Gold Crumple"
  },
  {
    "player": "AUS11 · Austrália · Jackson Irvine",
    "rarity": "Gold Crumple"
  },
  {
    "player": "AUS12 · Austrália · Riley McGree",
    "rarity": "Gold Crumple"
  },
  {
    "player": "AUS13 · Austrália · Seleção",
    "rarity": "Gold Crumple"
  },
  {
    "player": "AUS14 · Austrália · Aiden O'Neill",
    "rarity": "Gold Crumple"
  },
  {
    "player": "AUS15 · Austrália · Connor Metcalfe",
    "rarity": "Gold Crumple"
  },
  {
    "player": "AUS16 · Austrália · Patrick Yazbek",
    "rarity": "Gold Crumple"
  },
  {
    "player": "AUS17 · Austrália · Craig Goodwin",
    "rarity": "Gold Crumple"
  },
  {
    "player": "AUS18 · Austrália · Kusini Vengi",
    "rarity": "Gold Crumple"
  },
  {
    "player": "AUS19 · Austrália · Nestory Irankunda",
    "rarity": "Gold Crumple"
  },
  {
    "player": "AUS20 · Austrália · Mohamed Touré",
    "rarity": "Gold Crumple"
  }
];

export function reserveDemoCards(taken: {reward?:{player:string;rarity:string}}[], count:number) {
  const used=new Set(taken.map(e=>e.reward?.rarity+"|"+e.reward?.player));
  const pool=cards.filter(c=>!used.has(c.rarity+"|"+c.player));
  if(count>pool.length || count<1 || !Number.isInteger(count)) return [];
  return Array.from({length:count},()=>pool.splice(Math.floor(Math.random()*pool.length),1)[0]);
}
