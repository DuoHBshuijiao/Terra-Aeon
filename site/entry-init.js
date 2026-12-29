try{document.documentElement.dataset.theme=(window.PlanetPreferences ?? localStorage).getItem("atlas-theme")==="dark"?"dark":"light"}catch(e){document.documentElement.dataset.theme="light"}
