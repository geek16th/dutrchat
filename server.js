// server.js - Serveur avec toutes les fonctionnalités
const express = require('express');
const http = require('http');
const socketIO = require('socket.io');
const Database = require('./database');
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);
const io = socketIO(server, {
    cors: {
        origin: "*",
        methods: ["GET", "POST"]
    }
});

app.use(express.static('public'));
app.use(express.json());

// Initialisation base de données
const db = new Database();

// Stockage temporaire en mémoire pour les performances
const activeConnections = new Map(); // socket.id -> {userId, pseudo, salon}

// Utilitaire pour obtenir l'heure formatée
function getFormattedTime() {
    const now = new Date();
    return {
        display: now.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }),
        iso: now.toISOString(),
        timestamp: now.getTime()
    };
}

// API REST pour l'inscription/connexion
app.post('/api/register', async (req, res) => {
    try {
        const { pseudo, password } = req.body;
        
        if (!pseudo || !password) {
            return res.status(400).json({ error: 'Pseudo et mot de passe requis' });
        }
        
        if (password.length < 6) {
            return res.status(400).json({ error: 'Le mot de passe doit faire au moins 6 caractères' });
        }
        
        await db.createUser(pseudo, password);
        res.json({ success: true, message: 'Compte créé avec succès' });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.post('/api/login', async (req, res) => {
    try {
        const { pseudo, password } = req.body;
        
        if (!pseudo || !password) {
            return res.status(400).json({ error: 'Pseudo et mot de passe requis' });
        }
        
        const result = await db.authenticateUser(pseudo, password);
        
        if (result.success) {
            res.json({ 
                success: true, 
                user: result.user,
                message: 'Connexion réussie'
            });
        } else {
            res.status(401).json({ error: result.message });
        }
    } catch (error) {
        res.status(500).json({ error: 'Erreur serveur' });
    }
});

// Socket.IO
io.on('connection', (socket) => {
    console.log(`Nouvelle connexion: ${socket.id} (IP: ${socket.handshake.address})`);
    
    // Authentification via Socket.IO
    socket.on('authenticate', async (data) => {
        try {
            const { userId, pseudo } = data;
            
            // Vérifier que l'utilisateur existe
            const user = await db.get(
                'SELECT id, pseudo FROM utilisateurs WHERE id = ? AND pseudo = ?',
                [userId, pseudo]
            );
            
            if (!user) {
                socket.emit('auth-error', { message: 'Authentification invalide' });
                return;
            }
            
            // Mettre à jour le socket_id dans la base
            await db.updateSocketId(user.id, socket.id);
            
            // Stocker en mémoire
            activeConnections.set(socket.id, {
                userId: user.id,
                pseudo: user.pseudo,
                salon: null
            });
            
            console.log(`Utilisateur authentifié: ${user.pseudo} (${socket.id})`);
            
            // Envoyer les salons disponibles
            const salons = await db.getSalonsWithUserCount();
            socket.emit('liste-salons', salons);
            
            // Message de bienvenue avec historique si on revient dans un salon
            const lastRoom = await db.get(
                'SELECT salon_actuel FROM utilisateurs WHERE id = ?',
                [user.id]
            );
            
            if (lastRoom && lastRoom.salon_actuel) {
                socket.emit('message-systeme', 
                    `Bon retour ${user.pseudo}! Vous étiez dans le salon ${lastRoom.salon_actuel}`
                );
            } else {
                socket.emit('message-systeme', `Bienvenue ${user.pseudo}!`);
            }
            
        } catch (error) {
            console.error('Erreur d\'authentification:', error);
            socket.emit('auth-error', { message: 'Erreur d\'authentification' });
        }
    });
    
    // Rejoindre un salon
    socket.on('rejoindre-salon', async (nomSalon) => {
        const userData = activeConnections.get(socket.id);
        
        if (!userData) {
            socket.emit('erreur', { message: 'Vous devez être authentifié' });
            return;
        }
        
        try {
            // Quitter l'ancien salon si existant
            if (userData.salon) {
                await leaveRoom(socket, userData.salon);
            }
            
            // Rejoindre le nouveau salon
            socket.join(nomSalon);
            userData.salon = nomSalon;
            
            // Mettre à jour la base de données
            await db.updateUserRoom(socket.id, nomSalon);
            
            console.log(`${userData.pseudo} rejoint le salon ${nomSalon}`);
            
            // Charger l'historique des messages (même après redémarrage!)
            const historique = await db.getMessageHistory(nomSalon);
            historique.forEach(msg => {
                if (msg.isSystem) {
                    socket.emit('message-systeme', msg.texte);
                } else {
                    socket.emit('message-chat', {
                        pseudo: msg.pseudo,
                        texte: msg.texte,
                        heure: msg.heure,
                        timestamp: msg.timestamp
                    });
                }
            });
            
            // Confirmation au client
            socket.emit('salon-rejoint', {
                salon: nomSalon,
                nomSalon: nomSalon.charAt(0).toUpperCase() + nomSalon.slice(1)
            });
            
            // Message système aux autres
            const time = getFormattedTime();
            await db.saveMessage(
                nomSalon, 
                'Système', 
                `${userData.pseudo} a rejoint le salon`, 
                time.display, 
                true
            );
            
            socket.to(nomSalon).emit('message-systeme', 
                `${userData.pseudo} a rejoint le salon`
            );
            
            // Mettre à jour la liste des utilisateurs
            await updateUserList(nomSalon);
            
        } catch (error) {
            console.error('Erreur rejoindre salon:', error);
            socket.emit('erreur', { message: error.message });
        }
    });
    
    // Envoyer un message
    socket.on('nouveau-message', async (message) => {
        const userData = activeConnections.get(socket.id);
        
        if (!userData || !userData.salon) {
            socket.emit('erreur', { message: 'Vous devez rejoindre un salon d\'abord' });
            return;
        }
        
        try {
            // Validation du message
            if (!message || message.trim() === '') {
                socket.emit('erreur', { message: 'Le message ne peut pas être vide' });
                return;
            }
            
            if (message.length > 1000) {
                socket.emit('erreur', { message: 'Message trop long (max 1000 caractères)' });
                return;
            }
            
            const time = getFormattedTime();
            
            // Sauvegarder dans la base de données
            await db.saveMessage(
                userData.salon, 
                userData.pseudo, 
                message, 
                time.display
            );
            
            // Préparer les données du message
            const messageData = {
                pseudo: userData.pseudo,
                texte: message,
                heure: time.display,
                timestamp: time.iso,
                salon: userData.salon
            };
            
            // Envoyer à tous dans le salon
            io.to(userData.salon).emit('message-chat', messageData);
            
            console.log(`Message de ${userData.pseudo} dans ${userData.salon}: ${message}`);
            
        } catch (error) {
            console.error('Erreur envoi message:', error);
            socket.emit('erreur', { message: error.message });
        }
    });
    
    // Quitter le salon
    socket.on('quitter-salon', async () => {
        const userData = activeConnections.get(socket.id);
        
        if (userData && userData.salon) {
            await leaveRoom(socket, userData.salon);
            userData.salon = null;
            
            socket.emit('salon-quitte');
            socket.emit('message-systeme', 'Vous avez quitté le salon');
        }
    });
    
    // Déconnexion
    socket.on('disconnect', async () => {
        const userData = activeConnections.get(socket.id);
        
        if (userData) {
            console.log(`Déconnexion: ${userData.pseudo} (${socket.id})`);
            
            // Quitter le salon si nécessaire
            if (userData.salon) {
                await leaveRoom(socket, userData.salon, true);
            }
            
            // Nettoyer la base de données
            await db.disconnectUser(socket.id);
            
            // Nettoyer la mémoire
            activeConnections.delete(socket.id);
        }
    });
    
    // Gestion des erreurs
    socket.on('error', (error) => {
        console.error(`Erreur socket ${socket.id}:`, error);
    });
});

// Fonctions utilitaires
async function leaveRoom(socket, roomName, isDisconnect = false) {
    const userData = activeConnections.get(socket.id);
    
    if (!userData) return;
    
    socket.leave(roomName);
    
    // Message système
    const time = getFormattedTime();
    const message = isDisconnect 
        ? `${userData.pseudo} s'est déconnecté`
        : `${userData.pseudo} a quitté le salon`;
    
    await db.saveMessage(roomName, 'Système', message, time.display, true);
    
    socket.to(roomName).emit('message-systeme', message);
    
    // Mettre à jour la liste des utilisateurs
    await updateUserList(roomName);
}

async function updateUserList(roomName) {
    const users = await db.getUsersInRoom(roomName);
    io.to(roomName).emit('liste-utilisateurs-salon', { utilisateurs: users });
}

// Récupération des états au démarrage
async function restoreState() {
    console.log('Récupération de l\'état précédent...');
    
    const activeUsers = await db.getActiveUsers();
    console.log(`Utilisateurs actifs avant redémarrage: ${activeUsers.length}`);
    
    // Nettoyer les socket_id (car le serveur a redémarré)
    await db.run('UPDATE utilisateurs SET socket_id = NULL, salon_actuel = NULL');
    
    console.log('État restauré avec succès');
}

// Gestion propre de l'arrêt
process.on('SIGINT', async () => {
    console.log('\nArrêt propre du serveur...');
    await db.close();
    process.exit(0);
});

// Démarrer le serveur
const PORT = process.env.PORT || 3000;

server.listen(PORT, async () => {
    await restoreState();
    console.log('========================================');
    console.log('Serveur de chat sécurisé démarré');
    console.log(`URL: http://localhost:${PORT}`);
    console.log(`Base de données: ${db.dbPath}`);
    console.log('Fonctionnalités:');
    console.log('  ✓ Persistance après redémarrage');
    console.log('  ✓ Mots de passe chiffrés (bcrypt)');
    console.log('  ✓ Historique des messages');
    console.log('  ✓ Validation des messages');
    console.log('  ✓ Heures précises et fuseau horaire');
    console.log('========================================');
});