// reset-mysql.js - Réinitialise complètement la base MySQL (CORRIGÉ)
const mysql = require('mysql2/promise');

async function resetDatabase() {
    const config = {
        host: 'localhost',
        user: 'hassane', // ou votre utilisateur
        password: 'alkamane', // votre mot de passe (laisser vide si pas de mot de passe)
        database: 'chat'
    };
    
    // Demander les informations si non fournies
    if (!config.password) {
        console.log('⚠️  Pas de mot de passe défini pour MySQL');
        console.log('Si votre MySQL a un mot de passe, modifiez le fichier reset-mysql.js');
    }
    
    try {
        const connection = await mysql.createConnection({
            host: config.host,
            user: config.user,
            password: config.password
        });
        
        console.log('✅ Connexion à MySQL établie');
        
        // Supprimer la base si elle existe
        await connection.query(`DROP DATABASE IF EXISTS ${config.database}`);
        console.log(`✅ Base ${config.database} supprimée`);
        
        // Recréer la base
        await connection.query(`CREATE DATABASE ${config.database}`);
        console.log(`✅ Base ${config.database} créée`);
        
        // Utiliser la base
        await connection.query(`USE ${config.database}`);
        
        // Créer les tables avec syntaxe compatible
        console.log('Création des tables...');
        
        // Table utilisateurs
        await connection.query(`
            CREATE TABLE utilisateurs (
                id INT AUTO_INCREMENT PRIMARY KEY,
                pseudo VARCHAR(50) UNIQUE NOT NULL,
                password_hash VARCHAR(255) NOT NULL,
                socket_id VARCHAR(100),
                salon_actuel VARCHAR(50),
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                last_seen TIMESTAMP NULL,
                INDEX idx_pseudo (pseudo),
                INDEX idx_socket_id (socket_id),
                INDEX idx_salon_actuel (salon_actuel)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
        `);
        console.log('✅ Table utilisateurs créée');
        
        // Table messages - Version compatible toutes versions MySQL
        await connection.query(`
            CREATE TABLE messages (
                id INT AUTO_INCREMENT PRIMARY KEY,
                salon VARCHAR(50) NOT NULL,
                pseudo VARCHAR(50) NOT NULL,
                message TEXT NOT NULL,
                heure_affichage VARCHAR(10),
                timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP, -- Changé ici
                is_system BOOLEAN DEFAULT FALSE,
                INDEX idx_salon_timestamp (salon, timestamp),
                INDEX idx_pseudo (pseudo)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
        `);
        console.log('✅ Table messages créée');
        
        // Table salons
        await connection.query(`
            CREATE TABLE salons (
                id INT AUTO_INCREMENT PRIMARY KEY,
                nom VARCHAR(50) UNIQUE NOT NULL,
                description VARCHAR(255),
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
        `);
        console.log('✅ Table salons créée');
        
        // Salons par défaut
        const defaultSalons = [
            ['administration', 'Salon de l\'administration'],
            ['etudiants', 'Salon des étudiants'],
            ['professeurs', 'Salon des professeurs']
        ];
        
        for (const [nom, description] of defaultSalons) {
            await connection.query(
                'INSERT INTO salons (nom, description) VALUES (?, ?)',
                [nom, description]
            );
        }
        
        console.log('✅ Salons par défaut insérés');
        
        // Vérification
        const [tables] = await connection.query('SHOW TABLES');
        console.log('\n📊 Tables créées:');
        tables.forEach(table => {
            console.log(`  - ${table[`Tables_in_${config.database}`]}`);
        });
        
        // Vérifier structure messages
        const [columns] = await connection.query('DESCRIBE messages');
        console.log('\n📋 Structure table messages:');
        columns.forEach(col => {
            console.log(`  ${col.Field.padEnd(15)} ${col.Type.padEnd(20)} ${col.Null} ${col.Default || ''}`);
        });
        
        await connection.end();
        
        console.log('\n🎉 Base MySQL réinitialisée avec succès !');
        console.log('\n📝 Vous pouvez maintenant démarrer le serveur:');
        console.log('   node server-mysql.js');
        console.log('\n🔗 URL: http://localhost:3000');
        
    } catch (error) {
        console.error('\n❌ Erreur lors de la réinitialisation:', error.message);
        console.log('\n💡 Solutions possibles:');
        console.log('1. Vérifiez que MySQL/MariaDB est démarré');
        console.log('2. Vérifiez les identifiants dans reset-mysql.js');
        console.log('3. Essayez cette commande SQL manuellement:');
        console.log(`
   CREATE DATABASE IF NOT EXISTS chat_app;
   USE chat_app;
   
   CREATE TABLE IF NOT EXISTS messages (
        id INT AUTO_INCREMENT PRIMARY KEY,
        salon VARCHAR(50) NOT NULL,
        pseudo VARCHAR(50) NOT NULL,
        message TEXT NOT NULL,
        heure_affichage VARCHAR(10),
        timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        is_system BOOLEAN DEFAULT FALSE
   );
        `);
        process.exit(1);
    }
}

// Exécuter seulement si appelé directement
if (require.main === module) {
    resetDatabase();
}

module.exports = { resetDatabase };